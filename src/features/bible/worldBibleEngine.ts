import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";

export type WorldBibleEntryKind =
  | "character"
  | "organization"
  | "nation"
  | "culture"
  | "world_rule"
  | "location"
  | "costume"
  | "prop"
  | "product"
  | "art_style"
  | "brand_rule"
  | "custom";

export type WorldBibleScope = "series" | "project";

export type WorldBibleScopeFilter = "all" | WorldBibleScope;

export type WorldBibleKindFilter = "all" | WorldBibleEntryKind;

export interface WorldBibleKindMeta {
  readonly kind: WorldBibleEntryKind;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly descriptionJa: string;
  readonly placeholderTitle: string;
  readonly placeholderSummary: string;
  readonly badgeClass: string;
}

export const WORLD_BIBLE_KIND_ORDER: readonly WorldBibleEntryKind[] = [
  "character",
  "organization",
  "nation",
  "culture",
  "world_rule",
  "location",
  "costume",
  "prop",
  "product",
  "art_style",
  "brand_rule",
  "custom",
];

export const WORLD_BIBLE_KIND_META: Record<WorldBibleEntryKind, WorldBibleKindMeta> = {
  character: {
    kind: "character",
    labelJa: "人物・キャラクター",
    shortLabelJa: "人物",
    descriptionJa: "登場人物・出演者・ナレーターの性格・年齢・外見・話し方",
    placeholderTitle: "例: 主人公 アオイ",
    placeholderSummary: "年齢・立場・話し方・表情のクセなど外せない要点",
    badgeClass:
      "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]",
  },
  organization: {
    kind: "organization",
    labelJa: "組織・勢力・チーム",
    shortLabelJa: "組織",
    descriptionJa: "ギルド・部隊・企業・学校・制作チームなどの目的・構成・規約",
    placeholderTitle: "例: 港湾警備隊（旧区画支部）",
    placeholderSummary: "組織の目的・上下関係・紋章や制服の決まり",
    badgeClass:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  },
  nation: {
    kind: "nation",
    labelJa: "国・地域・自治領",
    shortLabelJa: "国",
    descriptionJa: "国家・地方・都市圏の地理・政体・外交関係・経済圏",
    placeholderTitle: "例: 蒼海連邦",
    placeholderSummary: "首都・統治形態・周辺国との関係・気候と産業",
    badgeClass:
      "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
  },
  culture: {
    kind: "culture",
    labelJa: "文化・生活習慣",
    shortLabelJa: "文化",
    descriptionJa: "言語・礼儀作法・食生活・祭事・建築様式や価値観の決まり",
    placeholderTitle: "例: 潮待ちの灯り（港町の慣習）",
    placeholderSummary: "挨拶・禁忌・祝い事・暮らしのリズムや所作",
    badgeClass:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
  },
  world_rule: {
    kind: "world_rule",
    labelJa: "世界のルール・法則",
    shortLabelJa: "世界のルール",
    descriptionJa: "技術水準・魔法や物理の制約・法律・条約など物語の前提条件",
    placeholderTitle: "例: 夜間航行禁止条約",
    placeholderSummary: "破ったときの帰結・例外条件・作劇上の絶対制約",
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  },
  costume: {
    kind: "costume",
    labelJa: "衣装・装い",
    shortLabelJa: "衣装",
    descriptionJa: "服装・靴・髪型・装飾品・季節やシーンごとの着替え規定",
    placeholderTitle: "例: 制服（夏服・カーディガンあり）",
    placeholderSummary: "生地の色味・シルエット・小物の有無・禁止アレンジ",
    badgeClass:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
  },
  location: {
    kind: "location",
    labelJa: "場所・舞台",
    shortLabelJa: "場所",
    descriptionJa: "ロケーション・背景美術・時間帯・光源と空間レイアウト",
    placeholderTitle: "例: 雨上がりの路地裏",
    placeholderSummary: "時間帯・色温度・反射・背景の奥行きと合成余白",
    badgeClass:
      "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  },
  prop: {
    kind: "prop",
    labelJa: "小物・アイテム",
    shortLabelJa: "小物",
    descriptionJa: "手持ち道具・家具・乗り物などのサイズ比・質感・扱い方",
    placeholderTitle: "例: スタジオ卓上ランプ",
    placeholderSummary: "実寸比・素材感・持ち方や光の当たり方の基準",
    badgeClass:
      "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]",
  },
  product: {
    kind: "product",
    labelJa: "商品・製品仕様",
    shortLabelJa: "商品",
    descriptionJa: "広告・紹介対象商品の正式名称・色・質感・ロゴ位置・NG表現",
    placeholderTitle: "例: 精密Bluetoothスピーカー（マット黒）",
    placeholderSummary: "正式表記・筐体色・金属粗さ・映してはいけない角度",
    badgeClass:
      "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  },
  art_style: {
    kind: "art_style",
    labelJa: "画風・トーン＆マナー",
    shortLabelJa: "画風",
    descriptionJa: "線画・陰影・ボケ・色調・音像など作品全体の質感ルール",
    placeholderTitle: "例: ティール＆アンバー映画調トーン",
    placeholderSummary: "コントラスト・彩度・音圧バランス・ナレーション帯域",
    badgeClass:
      "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
  },
  brand_rule: {
    kind: "brand_rule",
    labelJa: "ブランドの決まり",
    shortLabelJa: "ブランド",
    descriptionJa: "ロゴ余白・正式表記・禁止配色・法務/クレジット表記ルール",
    placeholderTitle: "例: ブランドロゴ最小余白・正式表記",
    placeholderSummary: "英数字表記ルール・公式カラーコード・アイソレーション規定",
    badgeClass:
      "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]",
  },
  custom: {
    kind: "custom",
    labelJa: "その他・自由項目",
    shortLabelJa: "その他",
    descriptionJa: "世界観用語・進行メモ・演出制約など自由な設定記事",
    placeholderTitle: "例: 字幕・クレジット表記メモ",
    placeholderSummary: "この作品・シリーズで共有しておきたい判断基準",
    badgeClass:
      "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]",
  },
};

export interface WorldBibleContext {
  readonly projectId: string | null;
  readonly projectTitle?: string | null;
  readonly seriesId: string | null;
  readonly seriesTitle?: string | null;
  /**
   * `#506` の共有範囲識別子。
   * - `string`: この共有範囲を持つシリーズ共通設定のみ表示
   * - `undefined`: `seriesId` 一致でシリーズ共通設定を表示
   * - `null`: シリーズ共有が明示的にオフ（シリーズ共通設定を混ぜない）
   */
  readonly sharedScopeId?: string | null;
  /** `#506` の各話識別子（`#508` 5 階層カスケードの「各話」層で利用） */
  readonly episodeId?: string | null;
  readonly episodeTitle?: string | null;
  readonly episodeNumber?: number | null;
}

/**
 * 共有素材ライブラリーの実体から完全に分離された、不変 assetId による見本参照。
 * `capturedTitle` / `capturedKind` は欠損時の確認・復元手がかりであり、照合キーには一切使わない。
 */
export interface LinkedSampleRef {
  readonly assetId: string;
  readonly roleLabel: string;
  readonly capturedTitle: string;
  readonly capturedKind: string;
  readonly note: string;
  readonly linkedAtIso: string;
}

export interface WorldBibleEntry {
  readonly entryId: string;
  readonly kind: WorldBibleEntryKind;
  readonly title: string;
  readonly disambiguationTag: string;
  readonly scope: WorldBibleScope;
  readonly seriesId: string | null;
  readonly sharedScopeId: string | null;
  readonly projectId: string | null;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly details: string;
  readonly tags?: readonly string[];
  readonly linkedSamples: readonly LinkedSampleRef[];
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export type LinkedSampleResolutionStatus = "resolved" | "missing";

export interface ResolvedLinkedSample {
  readonly ref: LinkedSampleRef;
  readonly status: LinkedSampleResolutionStatus;
  /** status === "resolved" のときのみ共有ライブラリーの実体が入る */
  readonly asset: AssetLibraryEntryDto_Serialize | null;
  /** status === "resolved" でかつ紐づけ時点から見本タイトルが改名された場合 true */
  readonly renamedSinceLink: boolean;
  /**
   * status === "missing" のとき、同じタイトルを持つ別 assetId の素材が存在するか（診断表示用）。
   * 絶対に自動置換しないこと。明示的な「別の見本へ付け替える」操作のみ許可する。
   */
  readonly sameTitleDifferentIdCandidates: readonly AssetLibraryEntryDto_Serialize[];
}

export interface WorldBibleFilterOptions {
  readonly context?: WorldBibleContext | null;
  readonly scopeFilter?: WorldBibleScopeFilter;
  readonly kindFilter?: WorldBibleKindFilter;
  readonly tagFilter?: string | null;
  readonly searchText?: string;
  readonly onlyWithMissingSamples?: boolean;
  readonly libraryEntries?: readonly AssetLibraryEntryDto_Serialize[];
}

export interface CreateWorldBibleEntryInput {
  readonly entryId?: string;
  readonly kind: WorldBibleEntryKind;
  readonly title: string;
  readonly disambiguationTag?: string;
  readonly scope: WorldBibleScope;
  readonly seriesId?: string | null;
  readonly sharedScopeId?: string | null;
  readonly projectId?: string | null;
  readonly summary?: string;
  readonly rules?: readonly string[];
  readonly details?: string;
  readonly tags?: readonly string[];
  readonly linkedSamples?: readonly LinkedSampleRef[];
  readonly nowIso?: string;
}

export interface UpdateWorldBibleEntryPatch {
  readonly kind?: WorldBibleEntryKind;
  readonly title?: string;
  readonly disambiguationTag?: string;
  readonly scope?: WorldBibleScope;
  readonly seriesId?: string | null;
  readonly sharedScopeId?: string | null;
  readonly projectId?: string | null;
  readonly summary?: string;
  readonly rules?: readonly string[];
  readonly details?: string;
  readonly tags?: readonly string[];
}

export interface LinkSampleInput {
  readonly asset: Pick<AssetLibraryEntryDto_Serialize, "id" | "title" | "kind">;
  readonly roleLabel?: string;
  readonly note?: string;
  readonly nowIso?: string;
}

export interface StyleBibleWorldCitation {
  readonly entryId: string;
  readonly kind: WorldBibleEntryKind;
  readonly kindLabelJa: string;
  readonly title: string;
  readonly disambiguationTag: string;
  readonly scope: WorldBibleScope;
  readonly scopeLabelJa: string;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly matchedSampleIds: readonly string[];
  readonly matchedSampleRoles: readonly string[];
}

export interface WorldBibleDocumentSnapshot {
  readonly version: 1;
  readonly entries: WorldBibleEntry[];
  readonly selectedEntryId: string | null;
}

let entrySequenceCounter = 0;

export function generateWorldBibleEntryId(nowMs = Date.now()): string {
  entrySequenceCounter += 1;
  const suffix = entrySequenceCounter.toString(36).padStart(3, "0");
  const stamp = Math.max(0, Math.floor(nowMs)).toString(36);
  return `wb_${stamp}_${suffix}`;
}

export function formatShortEntryId(entryId: string): string {
  const trimmed = entryId.trim();
  if (trimmed.length <= 10) return trimmed;
  return `#${trimmed.slice(-6)}`;
}

export function getWorldBibleScopeLabel(scope: WorldBibleScope): string {
  return scope === "series" ? "シリーズ共通" : "この作品のみ";
}

export function canUseSeriesScope(context?: WorldBibleContext | null): boolean {
  if (!context?.seriesId?.trim()) return false;
  return context.sharedScopeId !== null;
}

function normalizeTextKey(raw: string): string {
  return raw.trim().toLowerCase();
}

function normalizeRules(rules?: readonly string[] | null): string[] {
  if (!rules) return [];
  return rules.map((rule) => rule.trim()).filter((rule) => rule.length > 0);
}

export function normalizeWorldBibleTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 24);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
    if (cleaned.length >= 24) break;
  }
  return cleaned;
}

export function collectWorldBibleTags(
  entries: readonly WorldBibleEntry[],
): { readonly tag: string; readonly count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const entry of entries) {
    for (const tag of normalizeWorldBibleTags(entry.tags)) {
      const key = tag.toLowerCase();
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { tag, count: 1 });
      }
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "ja"));
}

function isValidEntryKind(raw: unknown): raw is WorldBibleEntryKind {
  return typeof raw === "string" && WORLD_BIBLE_KIND_ORDER.includes(raw as WorldBibleEntryKind);
}

export function cloneLinkedSampleRef(ref: LinkedSampleRef): LinkedSampleRef {
  return { ...ref };
}

export function cloneWorldBibleEntry(entry: WorldBibleEntry): WorldBibleEntry {
  return {
    ...entry,
    rules: [...entry.rules],
    tags: normalizeWorldBibleTags(entry.tags),
    linkedSamples: entry.linkedSamples.map(cloneLinkedSampleRef),
  };
}

/**
 * 厳格なスコープ分離判定。
 * - `project` スコープ: 現在開いている `projectId` と厳密一致するときのみ表示
 * - `series` スコープ: 現在開いている `seriesId` と厳密一致し、かつシリーズ共有が有効なときのみ表示
 * 別シリーズ・別作品・単発作品への混入を構造的に防ぐ。
 */
export function isEntryVisibleInContext(
  entry: WorldBibleEntry,
  context?: WorldBibleContext | null,
): boolean {
  if (!context) return true;

  if (entry.scope === "project") {
    const activeProjectId = context.projectId?.trim() || null;
    if (!activeProjectId || !entry.projectId) return false;
    return entry.projectId === activeProjectId;
  }

  // scope === "series"
  const activeSeriesId = context.seriesId?.trim() || null;
  if (!activeSeriesId || !entry.seriesId) return false;
  if (context.sharedScopeId === null) return false;
  if (entry.seriesId !== activeSeriesId) return false;
  if (
    entry.sharedScopeId &&
    context.sharedScopeId &&
    entry.sharedScopeId !== context.sharedScopeId
  ) {
    return false;
  }
  return true;
}

export function createWorldBibleEntry(input: CreateWorldBibleEntryInput): WorldBibleEntry {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const scope: WorldBibleScope =
    input.scope === "series" && input.seriesId?.trim() ? "series" : "project";
  const seriesId = scope === "series" ? (input.seriesId?.trim() ?? null) : null;
  const sharedScopeId = scope === "series" ? input.sharedScopeId?.trim() || null : null;
  const projectId = scope === "project" ? input.projectId?.trim() || null : null;

  return {
    entryId: input.entryId?.trim() || generateWorldBibleEntryId(),
    kind: input.kind,
    title: input.title.trim() || "名称未設定",
    disambiguationTag: (input.disambiguationTag ?? "").trim(),
    scope,
    seriesId,
    sharedScopeId,
    projectId,
    summary: (input.summary ?? "").trim(),
    rules: normalizeRules(input.rules),
    details: (input.details ?? "").trim(),
    tags: normalizeWorldBibleTags(input.tags),
    linkedSamples: (input.linkedSamples ?? []).map(cloneLinkedSampleRef),
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  };
}

export function updateWorldBibleEntry(
  entries: readonly WorldBibleEntry[],
  entryId: string,
  patch: UpdateWorldBibleEntryPatch,
  nowIso = new Date().toISOString(),
): WorldBibleEntry[] {
  return entries.map((entry) => {
    if (entry.entryId !== entryId) return entry;

    const nextScope = patch.scope ?? entry.scope;
    let nextSeriesId = patch.seriesId !== undefined ? patch.seriesId : entry.seriesId;
    let nextSharedScopeId =
      patch.sharedScopeId !== undefined ? patch.sharedScopeId : entry.sharedScopeId;
    let nextProjectId = patch.projectId !== undefined ? patch.projectId : entry.projectId;

    if (nextScope === "series") {
      nextSeriesId = nextSeriesId?.trim() || null;
      nextSharedScopeId = nextSharedScopeId?.trim() || null;
      nextProjectId = null;
    } else {
      nextProjectId = nextProjectId?.trim() || null;
      nextSeriesId = null;
      nextSharedScopeId = null;
    }

    return {
      ...entry,
      // entryId は絶対に不変
      kind: patch.kind ?? entry.kind,
      title: patch.title !== undefined ? patch.title : entry.title,
      disambiguationTag:
        patch.disambiguationTag !== undefined ? patch.disambiguationTag : entry.disambiguationTag,
      scope: nextScope,
      seriesId: nextSeriesId,
      sharedScopeId: nextSharedScopeId,
      projectId: nextProjectId,
      summary: patch.summary !== undefined ? patch.summary : entry.summary,
      rules: patch.rules !== undefined ? [...patch.rules] : entry.rules,
      details: patch.details !== undefined ? patch.details : entry.details,
      tags:
        patch.tags !== undefined
          ? normalizeWorldBibleTags(patch.tags)
          : normalizeWorldBibleTags(entry.tags),
      updatedAtIso: nowIso,
    };
  });
}

export function removeWorldBibleEntry(
  entries: readonly WorldBibleEntry[],
  entryId: string,
): WorldBibleEntry[] {
  return entries.filter((entry) => entry.entryId !== entryId);
}

/**
 * 設定記事へ見本を不変の `assetId` で紐づける（重複 `assetId` は役割・メモ更新として扱う）。
 */
export function linkSampleToEntry(
  entries: readonly WorldBibleEntry[],
  entryId: string,
  input: LinkSampleInput,
): WorldBibleEntry[] {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const assetId = input.asset.id.trim();
  if (!assetId) return [...entries];

  const defaultRole =
    input.asset.kind === "audio"
      ? "音の見本"
      : input.asset.kind === "video"
        ? "映像見本"
        : input.asset.kind === "model3d"
          ? "3D見本"
          : "ビジュアル見本";

  return entries.map((entry) => {
    if (entry.entryId !== entryId) return entry;
    const roleLabel = (input.roleLabel ?? "").trim() || defaultRole;
    const note = (input.note ?? "").trim();
    const existingIdx = entry.linkedSamples.findIndex((ref) => ref.assetId === assetId);
    const nextRef: LinkedSampleRef = {
      assetId,
      roleLabel,
      capturedTitle: input.asset.title,
      capturedKind: input.asset.kind,
      note,
      linkedAtIso: nowIso,
    };
    const nextSamples =
      existingIdx >= 0
        ? entry.linkedSamples.map((ref, idx) => (idx === existingIdx ? nextRef : ref))
        : [...entry.linkedSamples, nextRef];
    return {
      ...entry,
      linkedSamples: nextSamples,
      updatedAtIso: nowIso,
    };
  });
}

export function updateLinkedSampleMeta(
  entries: readonly WorldBibleEntry[],
  entryId: string,
  assetId: string,
  patch: { roleLabel?: string; note?: string },
  nowIso = new Date().toISOString(),
): WorldBibleEntry[] {
  return entries.map((entry) => {
    if (entry.entryId !== entryId) return entry;
    let changed = false;
    const nextSamples = entry.linkedSamples.map((ref) => {
      if (ref.assetId !== assetId) return ref;
      changed = true;
      return {
        ...ref,
        roleLabel: patch.roleLabel !== undefined ? patch.roleLabel : ref.roleLabel,
        note: patch.note !== undefined ? patch.note : ref.note,
      };
    });
    if (!changed) return entry;
    return {
      ...entry,
      linkedSamples: nextSamples,
      updatedAtIso: nowIso,
    };
  });
}

export function unlinkSampleFromEntry(
  entries: readonly WorldBibleEntry[],
  entryId: string,
  assetId: string,
  nowIso = new Date().toISOString(),
): WorldBibleEntry[] {
  return entries.map((entry) => {
    if (entry.entryId !== entryId) return entry;
    const nextSamples = entry.linkedSamples.filter((ref) => ref.assetId !== assetId);
    if (nextSamples.length === entry.linkedSamples.length) return entry;
    return {
      ...entry,
      linkedSamples: nextSamples,
      updatedAtIso: nowIso,
    };
  });
}

/**
 * 制作者が明示的に「別の見本へ付け替える」操作を行ったときのみ `assetId` を差し替える。
 * 欠損時に自動で呼ぶことは禁止。
 */
export function rebindLinkedSample(
  entries: readonly WorldBibleEntry[],
  entryId: string,
  oldAssetId: string,
  newAsset: Pick<AssetLibraryEntryDto_Serialize, "id" | "title" | "kind">,
  options?: { roleLabel?: string; note?: string; nowIso?: string },
): WorldBibleEntry[] {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const nextAssetId = newAsset.id.trim();
  if (!nextAssetId) return [...entries];

  return entries.map((entry) => {
    if (entry.entryId !== entryId) return entry;
    const target = entry.linkedSamples.find((ref) => ref.assetId === oldAssetId);
    if (!target) return entry;

    const alreadyHasNew =
      oldAssetId !== nextAssetId && entry.linkedSamples.some((ref) => ref.assetId === nextAssetId);

    const updatedRef: LinkedSampleRef = {
      assetId: nextAssetId,
      roleLabel: options?.roleLabel?.trim() || target.roleLabel,
      capturedTitle: newAsset.title,
      capturedKind: newAsset.kind,
      note: options?.note !== undefined ? options.note.trim() : target.note,
      linkedAtIso: nowIso,
    };

    const nextSamples: LinkedSampleRef[] = [];
    for (const ref of entry.linkedSamples) {
      if (ref.assetId === oldAssetId) {
        if (!alreadyHasNew) {
          nextSamples.push(updatedRef);
        }
      } else if (alreadyHasNew && ref.assetId === nextAssetId) {
        nextSamples.push(updatedRef);
      } else {
        nextSamples.push(ref);
      }
    }

    return {
      ...entry,
      linkedSamples: nextSamples,
      updatedAtIso: nowIso,
    };
  });
}

/**
 * 単一の見本参照を共有ライブラリー一覧に対して厳密 `assetId` 一致で解決する。
 * 同じタイトルの別素材が存在しても `assetId` が違う限り絶対に置き換えない。
 */
export function resolveLinkedSample(
  ref: LinkedSampleRef,
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[],
): ResolvedLinkedSample {
  const matched = libraryEntries.find((asset) => asset.id === ref.assetId) ?? null;
  if (matched) {
    return {
      ref,
      status: "resolved",
      asset: matched,
      renamedSinceLink:
        ref.capturedTitle.trim().length > 0 && matched.title.trim() !== ref.capturedTitle.trim(),
      sameTitleDifferentIdCandidates: [],
    };
  }

  const capturedTitleKey = normalizeTextKey(ref.capturedTitle);
  const sameTitleDifferentIdCandidates = capturedTitleKey
    ? libraryEntries.filter(
        (asset) => asset.id !== ref.assetId && normalizeTextKey(asset.title) === capturedTitleKey,
      )
    : [];

  return {
    ref,
    status: "missing",
    asset: null,
    renamedSinceLink: false,
    sameTitleDifferentIdCandidates,
  };
}

export function resolveEntryLinkedSamples(
  entry: WorldBibleEntry,
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[],
): ResolvedLinkedSample[] {
  return entry.linkedSamples.map((ref) => resolveLinkedSample(ref, libraryEntries));
}

export function countMissingSamplesForEntry(
  entry: WorldBibleEntry,
  libraryEntries: readonly AssetLibraryEntryDto_Serialize[],
): number {
  const idSet = new Set(libraryEntries.map((asset) => asset.id));
  let missing = 0;
  for (const ref of entry.linkedSamples) {
    if (!idSet.has(ref.assetId)) {
      missing += 1;
    }
  }
  return missing;
}

/**
 * 逆引き探索: 共有素材ライブラリーの不変 `assetId` から、その見本を参照している全設定記事を返す。
 * `context` を渡すと現在開いているシリーズ／作品の範囲だけに限定し、他案件の設定を混ぜない。
 */
export function findBibleEntriesBySampleAssetId(
  entries: readonly WorldBibleEntry[],
  assetId: string,
  context?: WorldBibleContext | null,
): WorldBibleEntry[] {
  const cleanId = assetId.trim();
  if (!cleanId) return [];
  return entries.filter(
    (entry) =>
      isEntryVisibleInContext(entry, context) &&
      entry.linkedSamples.some((ref) => ref.assetId === cleanId),
  );
}

/**
 * 表示中の設定記事群から同名のタイトルを検出し、正規化キーの Set を返す。
 */
export function detectDuplicateBibleEntryTitles(entries: readonly WorldBibleEntry[]): Set<string> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = normalizeTextKey(entry.title);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) duplicates.add(key);
  }
  return duplicates;
}

export function filterWorldBibleEntries(
  entries: readonly WorldBibleEntry[],
  options: WorldBibleFilterOptions = {},
): WorldBibleEntry[] {
  const scopeFilter: WorldBibleScopeFilter = options.scopeFilter ?? "all";
  const kindFilter: WorldBibleKindFilter = options.kindFilter ?? "all";
  const tokens = (options.searchText ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  const libraryById = options.libraryEntries
    ? new Map(options.libraryEntries.map((asset) => [asset.id, asset]))
    : null;

  return entries.filter((entry) => {
    if (!isEntryVisibleInContext(entry, options.context)) {
      return false;
    }
    if (scopeFilter !== "all" && entry.scope !== scopeFilter) {
      return false;
    }
    if (kindFilter !== "all" && entry.kind !== kindFilter) {
      return false;
    }
    if (options.tagFilter?.trim()) {
      const targetTagKey = options.tagFilter.trim().toLowerCase();
      const entryTags = normalizeWorldBibleTags(entry.tags);
      if (!entryTags.some((t) => t.toLowerCase() === targetTagKey)) {
        return false;
      }
    }
    if (options.onlyWithMissingSamples && libraryById) {
      const hasMissing = entry.linkedSamples.some((ref) => !libraryById.has(ref.assetId));
      if (!hasMissing) return false;
    }
    if (tokens.length > 0) {
      const linkedTexts = entry.linkedSamples.flatMap((ref) => {
        const liveTitle = libraryById?.get(ref.assetId)?.title ?? "";
        return [ref.assetId, ref.roleLabel, ref.capturedTitle, ref.note, liveTitle];
      });
      const haystack = [
        entry.entryId,
        entry.title,
        entry.disambiguationTag,
        WORLD_BIBLE_KIND_META[entry.kind].labelJa,
        WORLD_BIBLE_KIND_META[entry.kind].shortLabelJa,
        getWorldBibleScopeLabel(entry.scope),
        entry.summary,
        ...entry.rules,
        ...normalizeWorldBibleTags(entry.tags),
        entry.details,
        ...linkedTexts,
      ]
        .join("\n")
        .toLowerCase();

      for (const token of tokens) {
        if (!haystack.includes(token)) {
          return false;
        }
      }
    }
    return true;
  });
}

export function countWorldBibleEntriesByKind(
  entries: readonly WorldBibleEntry[],
): Record<WorldBibleKindFilter, number> {
  const counts: Record<WorldBibleKindFilter, number> = {
    all: entries.length,
    character: 0,
    organization: 0,
    nation: 0,
    culture: 0,
    world_rule: 0,
    location: 0,
    costume: 0,
    prop: 0,
    product: 0,
    art_style: 0,
    brand_rule: 0,
    custom: 0,
  };
  for (const entry of entries) {
    counts[entry.kind] += 1;
  }
  return counts;
}

/**
 * 統一スタイルバイブル（AI 制作指示書）へ渡す「根拠となる設定資料の出典」を収集する。
 */
export function buildStyleBibleCitationsForSamples(
  entries: readonly WorldBibleEntry[],
  sampleAssetIds: readonly string[],
  context?: WorldBibleContext | null,
): StyleBibleWorldCitation[] {
  const idSet = new Set(sampleAssetIds.map((id) => id.trim()).filter((id) => id.length > 0));
  if (idSet.size === 0) return [];

  const citations: StyleBibleWorldCitation[] = [];
  for (const entry of entries) {
    if (!isEntryVisibleInContext(entry, context)) continue;
    const matchedRefs = entry.linkedSamples.filter((ref) => idSet.has(ref.assetId));
    if (matchedRefs.length === 0) continue;

    citations.push({
      entryId: entry.entryId,
      kind: entry.kind,
      kindLabelJa: WORLD_BIBLE_KIND_META[entry.kind].labelJa,
      title: entry.title,
      disambiguationTag: entry.disambiguationTag,
      scope: entry.scope,
      scopeLabelJa: getWorldBibleScopeLabel(entry.scope),
      summary: entry.summary,
      rules: [...entry.rules],
      matchedSampleIds: matchedRefs.map((ref) => ref.assetId),
      matchedSampleRoles: matchedRefs.map((ref) => ref.roleLabel),
    });
  }
  return citations;
}

export function normalizeWorldBibleDocument(raw: unknown): WorldBibleDocumentSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<WorldBibleDocumentSnapshot>;
  if (!Array.isArray(candidate.entries)) return null;

  const entries: WorldBibleEntry[] = [];
  const seenIds = new Set<string>();
  for (const item of candidate.entries) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<WorldBibleEntry>;
    const entryId = typeof obj.entryId === "string" ? obj.entryId.trim() : "";
    if (!entryId || seenIds.has(entryId)) continue;
    seenIds.add(entryId);

    const kind: WorldBibleEntryKind = isValidEntryKind(obj.kind) ? obj.kind : "custom";
    const scope: WorldBibleScope = obj.scope === "series" && obj.seriesId ? "series" : "project";
    const linkedSamples: LinkedSampleRef[] = Array.isArray(obj.linkedSamples)
      ? obj.linkedSamples
          .filter((ref): ref is LinkedSampleRef => Boolean(ref && typeof ref === "object"))
          .map((ref) => ({
            assetId: typeof ref.assetId === "string" ? ref.assetId.trim() : "",
            roleLabel: typeof ref.roleLabel === "string" ? ref.roleLabel : "見本",
            capturedTitle: typeof ref.capturedTitle === "string" ? ref.capturedTitle : "",
            capturedKind: typeof ref.capturedKind === "string" ? ref.capturedKind : "image",
            note: typeof ref.note === "string" ? ref.note : "",
            linkedAtIso:
              typeof ref.linkedAtIso === "string" ? ref.linkedAtIso : new Date().toISOString(),
          }))
          .filter((ref) => ref.assetId.length > 0)
      : [];

    entries.push({
      entryId,
      kind,
      title: typeof obj.title === "string" ? obj.title : "名称未設定",
      disambiguationTag: typeof obj.disambiguationTag === "string" ? obj.disambiguationTag : "",
      scope,
      seriesId: scope === "series" && typeof obj.seriesId === "string" ? obj.seriesId : null,
      sharedScopeId:
        scope === "series" && typeof obj.sharedScopeId === "string" ? obj.sharedScopeId : null,
      projectId: scope === "project" && typeof obj.projectId === "string" ? obj.projectId : null,
      summary: typeof obj.summary === "string" ? obj.summary : "",
      rules: Array.isArray(obj.rules)
        ? obj.rules.filter((rule): rule is string => typeof rule === "string")
        : [],
      details: typeof obj.details === "string" ? obj.details : "",
      tags: normalizeWorldBibleTags(obj.tags),
      linkedSamples,
      createdAtIso:
        typeof obj.createdAtIso === "string" ? obj.createdAtIso : new Date().toISOString(),
      updatedAtIso:
        typeof obj.updatedAtIso === "string" ? obj.updatedAtIso : new Date().toISOString(),
    });
  }

  return {
    version: 1,
    entries,
    selectedEntryId:
      typeof candidate.selectedEntryId === "string" && seenIds.has(candidate.selectedEntryId)
        ? candidate.selectedEntryId
        : (entries[0]?.entryId ?? null),
  };
}

/**
 * 初回起動時に設定資料ワークスペースの使い方をすぐ確認できるスターター設定を生成する。
 * 共有素材ライブラリーの初期シード素材 (`lib_bt_speaker_01` 等) に不変 ID で紐づく。
 */
export function createStarterWorldBibleEntries(context: WorldBibleContext): WorldBibleEntry[] {
  const hasSeries = canUseSeriesScope(context);
  const projectId = context.projectId?.trim() || "__default__";
  const seriesId = hasSeries ? context.seriesId : null;
  const sharedScopeId = hasSeries ? (context.sharedScopeId ?? null) : null;
  const baseScope: WorldBibleScope = hasSeries ? "series" : "project";
  const baseSeriesId = hasSeries ? seriesId : null;
  const baseProjectId = hasSeries ? null : projectId;
  const nowIso = "2026-12-22T09:00:00.000Z";

  return [
    createWorldBibleEntry({
      entryId: "wb_seed_product_speaker",
      kind: "product",
      title: "精密Bluetoothスピーカー",
      disambiguationTag: "2026冬・マット黒モデル",
      scope: baseScope,
      seriesId: baseSeriesId,
      sharedScopeId,
      projectId: baseProjectId,
      summary:
        "プロダクトCM主役機。陽極酸化マットアルミ筐体・1.4mmピッチの規則パンチンググリル・右端の淡いアンバーLEDを厳守。",
      rules: [
        "筐体の金属粗さは 0.34 前後を保ち、鏡面反射で白飛びさせない",
        "正面グリル穴は 1.4mm ピッチを維持してモアレを防ぐ",
        "右端のLEDは暖色アンバーのみ（青色・赤色発光はNG）",
      ],
      details:
        "3Dカット・サムネイル静止画のどちらでも同一の寸法比（W180×H85×D72mm）を維持する。底面シリコン足による接地影を必ず残すこと。",
      linkedSamples: [
        {
          assetId: "lib_bt_speaker_01",
          roleLabel: "製品3D正本モデル",
          capturedTitle: "精密Bluetoothスピーカー (GLB)",
          capturedKind: "model3d",
          note: "筐体の面取り分割とLED位置の基準",
          linkedAtIso: nowIso,
        },
        {
          assetId: "lib_cinematic_bgm_04",
          roleLabel: "製品紹介トーン音見本",
          capturedTitle: "シネマティックBGM (WAV)",
          capturedKind: "audio",
          note: "96 BPM・ナレーション被り回避の基準ミックス",
          linkedAtIso: nowIso,
        },
      ],
      nowIso,
    }),
    createWorldBibleEntry({
      entryId: "wb_seed_location_alley",
      kind: "location",
      title: "雨上がりのネオン路地裏",
      disambiguationTag: "導入カット・夜景背景",
      scope: "project",
      projectId,
      summary:
        "ティール＆アンバーの補色設計で手前の商品・人物を浮かび上がらせる浅ボケ夜景。中央被写体エリアは暗めに抑える。",
      rules: [
        "中央の合成エリア輝度は 18〜32% に抑えてテロップ視認性を確保する",
        "濡れた路面の反射はティール（左）とアンバー（右）の対比を崩さない",
      ],
      details:
        "本編導入およびサムネイル背景で共通利用。カメラ焦点距離は浅い被写界深度を維持し、背景看板の文字が読めない程度にボカす。",
      linkedSamples: [
        {
          assetId: "lib_neon_city_03",
          roleLabel: "背景ビジュアル見本",
          capturedTitle: "ネオン都市背景 (PNG)",
          capturedKind: "image",
          note: "4K合成基準・中央暗部レイアウト",
          linkedAtIso: nowIso,
        },
      ],
      nowIso,
    }),
    createWorldBibleEntry({
      entryId: "wb_seed_prop_lamp",
      kind: "prop",
      title: "スタジオ卓上ランプ",
      disambiguationTag: "書斎シーン・間接光基準",
      scope: baseScope,
      seriesId: baseSeriesId,
      sharedScopeId,
      projectId: baseProjectId,
      summary:
        "真鍮ベースと3000Kフロストガラスシェードの建築照明小物。書斎カットの暖色キーライト兼小道具として統一使用。",
      rules: [
        "色温度は 3000K 暖色を維持し、白昼光に寄せない",
        "真鍮アームは金属度 0.92・粗さ 0.24 で落ち着いた光沢にする",
      ],
      details: "背景ボケ越しでもガラスシェードの柔らかな滲みが視認できる配置にする。",
      linkedSamples: [
        {
          assetId: "lib_desk_lamp_02",
          roleLabel: "小物3D見本",
          capturedTitle: "スタジオ卓上ランプ (GLTF)",
          capturedKind: "model3d",
          note: "透過率 0.72 のフロストガラス基準",
          linkedAtIso: nowIso,
        },
      ],
      nowIso,
    }),
    createWorldBibleEntry({
      entryId: "wb_seed_brand_rule",
      kind: "brand_rule",
      title: "ブランド正式表記・カラー規定",
      disambiguationTag: "全媒体共通ガイド",
      scope: baseScope,
      seriesId: baseSeriesId,
      sharedScopeId,
      projectId: baseProjectId,
      summary:
        "製品名・ロゴ余白・クレジット表記の統一ルール。テロップやサムネイル制作時に表記揺れを防ぐ。",
      rules: [
        "製品名は半角英数字の「Bluetooth」表記に統一し、カタカナ混在を避ける",
        "ロゴ周囲はロゴ高さの 0.5 倍以上の余白（アイソレーション）を確保する",
        "背景が暗い場合は白抜きロゴ、明るい場合は濃紺ロゴのみ使用する",
      ],
      details:
        "広告納品前の最終チェック項目。動画エンディングのクレジットでも同じルールを適用する。",
      linkedSamples: [
        {
          assetId: "lib_bt_speaker_01",
          roleLabel: "公式カラー・質感基準",
          capturedTitle: "精密Bluetoothスピーカー (GLB)",
          capturedKind: "model3d",
          note: "マット黒＋アンバーLEDのブランド配色見本",
          linkedAtIso: nowIso,
        },
      ],
      nowIso,
    }),
  ];
}
