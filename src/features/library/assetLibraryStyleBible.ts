import type {
  AssetGeometrySpecsDto,
  AssetLibraryEntryDto_Serialize,
  AssetLibraryKindDto,
} from "../../generated/bindings";
import {
  ASSET_KIND_META,
  type AssetLibraryKindFilter,
  type AssetLibrarySortBy,
  formatCompactGeometryBadge,
  formatFileSizeLabel,
  formatGeometryBounds,
} from "./assetLibraryClient";

export interface LibraryTagCount {
  tag: string;
  count: number;
}

export interface LibrarySmartFilterOptions {
  text?: string;
  kind?: AssetLibraryKindFilter;
  minRating?: number;
  onlyWithScript?: boolean;
  selectedTags?: readonly string[];
  tag?: string | null;
  sortBy?: AssetLibrarySortBy;
}

export interface AssetComparisonSideSummary {
  id: string;
  title: string;
  kind: AssetLibraryKindDto;
  kindLabelJa: string;
  originalFilename: string;
  fileExtension: string;
  rating: number;
  styleSummary: string;
  qualityNotes: string;
  tags: string[];
  hasPrompt: boolean;
  promptLength: number;
  promptPreview: string;
  hasScript: boolean;
  scriptLanguage: string | null;
  scriptLineCount: number;
  fileSizeBytes: number | null;
  fileSizeLabel: string;
  usedInProjectsCount: number;
  usedInProjects: string[];
  geometry: AssetGeometrySpecsDto | null;
  geometryBadge: string | null;
  boundsLabel: string | null;
}

export interface AssetGeometryComparison {
  bothHaveGeometry: boolean;
  leftFormat: string | null;
  rightFormat: string | null;
  triangleDiff: number | null;
  vertexDiff: number | null;
  materialDiff: number | null;
  summaryJa: string;
}

export interface AssetComparisonReport {
  left: AssetComparisonSideSummary;
  right: AssetComparisonSideSummary;
  ratingDiff: number;
  ratingVerdictJa: string;
  sameKind: boolean;
  commonTags: string[];
  leftOnlyTags: string[];
  rightOnlyTags: string[];
  scriptLineDiff: number;
  scriptComparisonSummaryJa: string;
  promptComparisonSummaryJa: string;
  geometryComparison: AssetGeometryComparison | null;
  commonalities: string[];
  differences: string[];
}

export type StyleBibleFormat = "standard" | "compact";

export interface StyleBibleSourceCitation {
  readonly entryId: string;
  readonly kindLabelJa: string;
  readonly title: string;
  readonly disambiguationTag?: string;
  readonly scopeLabelJa: string;
  readonly summary: string;
  readonly rules: readonly string[];
  readonly matchedSampleRoles?: readonly string[];
}

export interface MultiAssetStyleBibleOptions {
  targetTheme?: string;
  format?: StyleBibleFormat;
  maxScriptExcerptLines?: number;
  worldBibleCitations?: readonly StyleBibleSourceCitation[];
}

export interface MultiAssetStyleBibleResult {
  markdown: string;
  format: StyleBibleFormat;
  targetTheme: string;
  referenceCount: number;
  referenceIds: string[];
  referenceTitles: string[];
  averageRating: number;
  minRating: number;
  maxRating: number;
  commonTags: string[];
  allTags: string[];
  kinds: AssetLibraryKindDto[];
  scriptLanguages: string[];
  fileExtensions: string[];
  englishKeywords: string[];
  citations: StyleBibleSourceCitation[];
}

const JA_TAG_TO_ENGLISH_KEYWORD: Record<string, string> = {
  "3dモデル": "3D model",
  ガジェット: "industrial gadget",
  プロダクト: "product design",
  金属質感: "brushed metallic PBR",
  cm品質: "commercial studio quality",
  照明: "architectural lighting",
  ガラス: "frosted glass",
  真鍮: "brushed brass",
  インテリア: "interior prop",
  背景: "compositing backdrop",
  ネオン: "neon reflection",
  サイバー: "cyberpunk moody",
  "4k": "4K high-resolution",
  合成用: "clean negative space for compositing",
  bgm: "cinematic underscore BGM",
  シネマティック: "cinematic tone",
  解説向け: "narration-friendly mix",
  "48khz": "48kHz 24-bit WAV",
  ピアノ: "felt piano",
  カメラ: "precision optical hardware",
  光学: "optical glass",
  承認済: "approved production benchmark",
  再利用: "series reusable asset",
};

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

function hasNonEmptyScript(entry: AssetLibraryEntryDto_Serialize): boolean {
  return Boolean(entry.recipe.script && entry.recipe.script.trim().length > 0);
}

function countNonEmptyLines(text: string | undefined): number {
  if (!text?.trim()) return 0;
  return text.replace(/\r\n/g, "\n").trimEnd().split("\n").length;
}

function extractFileExtension(entry: AssetLibraryEntryDto_Serialize): string {
  if (entry.geometry?.format?.trim()) {
    return `.${entry.geometry.format.trim().toLowerCase().replace(/^\./, "")}`;
  }
  const filename = entry.originalFilename.trim();
  const dotIdx = filename.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < filename.length - 1) {
    return `.${filename.slice(dotIdx + 1).toLowerCase()}`;
  }
  switch (entry.kind) {
    case "model3d":
      return ".glb";
    case "video":
      return ".mp4";
    case "audio":
      return ".wav";
    default:
      return ".png";
  }
}

function resolveScriptLanguage(entry: AssetLibraryEntryDto_Serialize): string | null {
  if (!hasNonEmptyScript(entry)) {
    return entry.recipe.language?.trim() || null;
  }
  return entry.recipe.language?.trim() || "python";
}

function truncateText(raw: string, maxChars: number): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Aggregates and ranks the most frequent tags across library entries.
 */
export function extractTopLibraryTags(
  entries: readonly AssetLibraryEntryDto_Serialize[],
  limit = 12,
): LibraryTagCount[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const entry of entries) {
    const seenInEntry = new Set<string>();
    for (const rawTag of entry.recipe.tags) {
      const label = rawTag.trim();
      if (!label) continue;
      const key = normalizeKey(label);
      if (seenInEntry.has(key)) continue;
      seenInEntry.add(key);
      const current = counts.get(key);
      if (current) {
        current.count += 1;
      } else {
        counts.set(key, { label, count: 1 });
      }
    }
  }
  const sorted = Array.from(counts.values())
    .map(({ label, count }) => ({ tag: label, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "ja"));
  return limit > 0 ? sorted.slice(0, limit) : sorted;
}

/**
 * Pure multi-criteria filter & sorter supporting rating threshold, script-only filter,
 * multi-tag chip intersection, kind tabs, and full-text Japanese/English keyword search.
 */
export function filterLibraryEntries(
  entries: readonly AssetLibraryEntryDto_Serialize[],
  options: LibrarySmartFilterOptions = {},
): AssetLibraryEntryDto_Serialize[] {
  const kind: AssetLibraryKindFilter = options.kind ?? "all";
  const minRating = Math.max(0, Math.min(5, Math.floor(options.minRating ?? 0)));
  const onlyWithScript = Boolean(options.onlyWithScript);
  const sortBy: AssetLibrarySortBy = options.sortBy ?? "updated_desc";

  const requiredTagKeys: string[] = [];
  const seenTagKeys = new Set<string>();
  const addTagKey = (raw: string | null | undefined) => {
    if (!raw) return;
    const key = normalizeKey(raw);
    if (!key || seenTagKeys.has(key)) return;
    seenTagKeys.add(key);
    requiredTagKeys.push(key);
  };
  addTagKey(options.tag);
  if (options.selectedTags) {
    for (const rawTag of options.selectedTags) {
      addTagKey(rawTag);
    }
  }

  const tokens = (options.text ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  const filtered = entries.filter((entry) => {
    if (kind !== "all" && entry.kind !== kind) {
      return false;
    }
    if (minRating > 0 && entry.recipe.rating < minRating) {
      return false;
    }
    if (onlyWithScript && !hasNonEmptyScript(entry)) {
      return false;
    }
    if (requiredTagKeys.length > 0) {
      const entryTagKeys = new Set(entry.recipe.tags.map((tag) => normalizeKey(tag)));
      for (const reqKey of requiredTagKeys) {
        if (!entryTagKeys.has(reqKey)) {
          return false;
        }
      }
    }
    if (tokens.length > 0) {
      const haystack = [
        entry.title,
        entry.originalFilename,
        entry.kind,
        ASSET_KIND_META[entry.kind].labelJa,
        entry.recipe.styleSummary,
        entry.recipe.qualityNotes,
        entry.recipe.prompt ?? "",
        entry.recipe.script ?? "",
        entry.recipe.language ?? "",
        ...entry.recipe.tags,
        ...entry.usedInProjects,
        entry.geometry?.format ?? "",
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

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (sortBy) {
      case "rating_desc":
        if (b.recipe.rating !== a.recipe.rating) return b.recipe.rating - a.recipe.rating;
        return b.updatedAtIso.localeCompare(a.updatedAtIso);
      case "usage_desc":
        if (b.usedInProjects.length !== a.usedInProjects.length) {
          return b.usedInProjects.length - a.usedInProjects.length;
        }
        return b.updatedAtIso.localeCompare(a.updatedAtIso);
      case "title_asc":
        return a.title.localeCompare(b.title, "ja");
      default:
        return b.updatedAtIso.localeCompare(a.updatedAtIso);
    }
  });
  return sorted;
}

function buildSideSummary(entry: AssetLibraryEntryDto_Serialize): AssetComparisonSideSummary {
  const promptText = entry.recipe.prompt?.trim() ?? "";
  const scriptPresent = hasNonEmptyScript(entry);
  return {
    id: entry.id,
    title: entry.title,
    kind: entry.kind,
    kindLabelJa: ASSET_KIND_META[entry.kind].labelJa,
    originalFilename: entry.originalFilename,
    fileExtension: extractFileExtension(entry),
    rating: entry.recipe.rating,
    styleSummary: entry.recipe.styleSummary.trim(),
    qualityNotes: entry.recipe.qualityNotes.trim(),
    tags: entry.recipe.tags.map((t) => t.trim()).filter((t) => t.length > 0),
    hasPrompt: promptText.length > 0,
    promptLength: promptText.length,
    promptPreview: promptText ? truncateText(promptText, 120) : "",
    hasScript: scriptPresent,
    scriptLanguage: resolveScriptLanguage(entry),
    scriptLineCount: countNonEmptyLines(entry.recipe.script),
    fileSizeBytes: entry.fileSizeBytes,
    fileSizeLabel: formatFileSizeLabel(entry.fileSizeBytes),
    usedInProjectsCount: entry.usedInProjects.length,
    usedInProjects: [...entry.usedInProjects],
    geometry: entry.geometry,
    geometryBadge: formatCompactGeometryBadge(entry.geometry),
    boundsLabel: entry.geometry ? formatGeometryBounds(entry.geometry.boundsSize) : null,
  };
}

/**
 * Builds a structured side-by-side comparison model between two library candidate assets.
 */
export function buildAssetComparisonReport(
  leftEntry: AssetLibraryEntryDto_Serialize,
  rightEntry: AssetLibraryEntryDto_Serialize,
): AssetComparisonReport {
  const left = buildSideSummary(leftEntry);
  const right = buildSideSummary(rightEntry);

  const ratingDiff = left.rating - right.rating;
  const ratingVerdictJa =
    ratingDiff > 0
      ? `左が +${ratingDiff} 高い（★${left.rating} vs ★${right.rating}）`
      : ratingDiff < 0
        ? `右が +${Math.abs(ratingDiff)} 高い（★${left.rating} vs ★${right.rating}）`
        : `同評価（★${left.rating}）`;

  const sameKind = left.kind === right.kind;

  const leftTagMap = new Map<string, string>();
  for (const tag of left.tags) {
    const key = normalizeKey(tag);
    if (!leftTagMap.has(key)) leftTagMap.set(key, tag);
  }
  const rightTagMap = new Map<string, string>();
  for (const tag of right.tags) {
    const key = normalizeKey(tag);
    if (!rightTagMap.has(key)) rightTagMap.set(key, tag);
  }

  const commonTags: string[] = [];
  const leftOnlyTags: string[] = [];
  const rightOnlyTags: string[] = [];

  for (const [key, label] of leftTagMap.entries()) {
    if (rightTagMap.has(key)) {
      commonTags.push(label);
    } else {
      leftOnlyTags.push(label);
    }
  }
  for (const [key, label] of rightTagMap.entries()) {
    if (!leftTagMap.has(key)) {
      rightOnlyTags.push(label);
    }
  }

  const scriptLineDiff = left.scriptLineCount - right.scriptLineCount;
  let scriptComparisonSummaryJa: string;
  if (left.hasScript && right.hasScript) {
    const deltaLabel =
      scriptLineDiff === 0
        ? "行数一致"
        : scriptLineDiff > 0
          ? `左が +${scriptLineDiff} 行`
          : `右が +${Math.abs(scriptLineDiff)} 行`;
    scriptComparisonSummaryJa = `両方スクリプトあり（左: ${left.scriptLanguage ?? "python"} ${left.scriptLineCount}行 / 右: ${right.scriptLanguage ?? "python"} ${right.scriptLineCount}行・${deltaLabel}）`;
  } else if (left.hasScript) {
    scriptComparisonSummaryJa = `左のみ生成スクリプトあり（${left.scriptLanguage ?? "python"}・${left.scriptLineCount}行）`;
  } else if (right.hasScript) {
    scriptComparisonSummaryJa = `右のみ生成スクリプトあり（${right.scriptLanguage ?? "python"}・${right.scriptLineCount}行）`;
  } else {
    scriptComparisonSummaryJa = "両方とも生成スクリプト未登録（プロンプト・品質メモ中心）";
  }

  let promptComparisonSummaryJa: string;
  if (left.hasPrompt && right.hasPrompt) {
    const diff = left.promptLength - right.promptLength;
    const diffText =
      diff === 0 ? "文字数同じ" : diff > 0 ? `左が +${diff} 文字` : `右が +${Math.abs(diff)} 文字`;
    promptComparisonSummaryJa = `両方プロンプトあり（左 ${left.promptLength}文字 / 右 ${right.promptLength}文字・${diffText}）`;
  } else if (left.hasPrompt) {
    promptComparisonSummaryJa = `左のみプロンプトあり（${left.promptLength}文字）`;
  } else if (right.hasPrompt) {
    promptComparisonSummaryJa = `右のみプロンプトあり（${right.promptLength}文字）`;
  } else {
    promptComparisonSummaryJa = "両方ともプロンプト未登録";
  }

  let geometryComparison: AssetGeometryComparison | null = null;
  if (left.geometry || right.geometry) {
    if (left.geometry && right.geometry) {
      const triangleDiff = left.geometry.triangleCount - right.geometry.triangleCount;
      const vertexDiff = left.geometry.vertexCount - right.geometry.vertexCount;
      const materialDiff = left.geometry.materialCount - right.geometry.materialCount;
      const triDeltaText =
        triangleDiff === 0
          ? "三角形数一致"
          : triangleDiff > 0
            ? `左が +${triangleDiff.toLocaleString("ja-JP")} 三角多い`
            : `右が +${Math.abs(triangleDiff).toLocaleString("ja-JP")} 三角多い`;
      geometryComparison = {
        bothHaveGeometry: true,
        leftFormat: left.geometry.format.toUpperCase(),
        rightFormat: right.geometry.format.toUpperCase(),
        triangleDiff,
        vertexDiff,
        materialDiff,
        summaryJa: `${left.geometry.format.toUpperCase()} vs ${right.geometry.format.toUpperCase()}（${triDeltaText}）`,
      };
    } else {
      geometryComparison = {
        bothHaveGeometry: false,
        leftFormat: left.geometry ? left.geometry.format.toUpperCase() : null,
        rightFormat: right.geometry ? right.geometry.format.toUpperCase() : null,
        triangleDiff: null,
        vertexDiff: null,
        materialDiff: null,
        summaryJa: left.geometry
          ? `左のみ 3D ジオメトリ仕様あり（${left.geometry.format.toUpperCase()}）`
          : `右のみ 3D ジオメトリ仕様あり（${right.geometry?.format.toUpperCase() ?? "3D"}）`,
      };
    }
  }

  const commonalities: string[] = [];
  const differences: string[] = [];

  if (sameKind) {
    commonalities.push(`同じ素材種別（${left.kindLabelJa}）`);
  } else {
    differences.push(`素材種別が異なる（左: ${left.kindLabelJa} / 右: ${right.kindLabelJa}）`);
  }

  if (ratingDiff === 0) {
    commonalities.push(`同じ品質評価（★${left.rating}/5）`);
  } else {
    differences.push(ratingVerdictJa);
  }

  if (commonTags.length > 0) {
    commonalities.push(
      `共通タグ ${commonTags.length} 件（${commonTags.map((t) => `#${t}`).join(" ")}）`,
    );
  } else {
    differences.push("共通タグなし（別カテゴリ・別テイストの組み合わせ）");
  }

  if (leftOnlyTags.length > 0 || rightOnlyTags.length > 0) {
    differences.push(
      `固有タグ差分（左のみ ${leftOnlyTags.length} 件 / 右のみ ${rightOnlyTags.length} 件）`,
    );
  }

  if (left.hasScript && right.hasScript) {
    const sameLang =
      normalizeKey(left.scriptLanguage ?? "python") ===
      normalizeKey(right.scriptLanguage ?? "python");
    if (sameLang) {
      commonalities.push(`どちらも ${left.scriptLanguage ?? "python"} 生成スクリプト付き`);
    } else {
      differences.push(
        `生成スクリプト言語が異なる（左: ${left.scriptLanguage} / 右: ${right.scriptLanguage}）`,
      );
    }
    if (scriptLineDiff !== 0) {
      differences.push(
        `スクリプト規模差（左 ${left.scriptLineCount}行 vs 右 ${right.scriptLineCount}行）`,
      );
    }
  } else if (left.hasScript !== right.hasScript) {
    differences.push(scriptComparisonSummaryJa);
  }

  if (left.hasPrompt && right.hasPrompt) {
    commonalities.push("どちらも AI プロンプト控えを保持");
  } else if (left.hasPrompt !== right.hasPrompt) {
    differences.push(promptComparisonSummaryJa);
  }

  const sharedProjects = left.usedInProjects.filter((proj) => right.usedInProjects.includes(proj));
  if (sharedProjects.length > 0) {
    commonalities.push(`同一作品で併用実績あり（${sharedProjects.join("・")}）`);
  }

  if (geometryComparison?.bothHaveGeometry && geometryComparison.triangleDiff !== 0) {
    differences.push(`3D 密度差: ${geometryComparison.summaryJa}`);
  }

  return {
    left,
    right,
    ratingDiff,
    ratingVerdictJa,
    sameKind,
    commonTags,
    leftOnlyTags,
    rightOnlyTags,
    scriptLineDiff,
    scriptComparisonSummaryJa,
    promptComparisonSummaryJa,
    geometryComparison,
    commonalities,
    differences,
  };
}

function collectEnglishKeywords(entries: readonly AssetLibraryEntryDto_Serialize[]): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  const pushKw = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    keywords.push(clean);
  };

  for (const entry of entries) {
    if (entry.kind === "model3d") {
      pushKw("PBR 3D asset");
      if (entry.geometry?.format) {
        pushKw(entry.geometry.format.toUpperCase());
      }
    } else if (entry.kind === "image") {
      pushKw("high-res compositing image");
    } else if (entry.kind === "audio") {
      pushKw("broadcast-ready audio");
    } else if (entry.kind === "video") {
      pushKw("pro video footage");
    }

    for (const tag of entry.recipe.tags) {
      const mapped = JA_TAG_TO_ENGLISH_KEYWORD[normalizeKey(tag)];
      if (mapped) {
        pushKw(mapped);
      } else if (/^[A-Za-z0-9][A-Za-z0-9\s._-]{1,28}$/.test(tag.trim())) {
        pushKw(tag.trim());
      }
    }

    if (entry.recipe.script && /PBRMaterial/i.test(entry.recipe.script)) {
      pushKw("PBRMaterial");
    }
    if (entry.recipe.script && /trimesh/i.test(entry.recipe.script)) {
      pushKw("trimesh procedural mesh");
    }
    if (entry.recipe.script && /\bbpy\b/i.test(entry.recipe.script)) {
      pushKw("Blender Python (bpy)");
    }
    if (entry.recipe.prompt) {
      const englishChunks = entry.recipe.prompt.match(/[A-Za-z][A-Za-z0-9-]{2,}/g) ?? [];
      for (const word of englishChunks) {
        const lower = word.toLowerCase();
        if (
          [
            "bokeh",
            "teal",
            "amber",
            "neon",
            "minimal",
            "analog",
            "piano",
            "lufs",
            "bpm",
            "glb",
            "gltf",
            "pbr",
            "studio",
            "matte",
            "frosted",
            "brass",
            "aluminum",
          ].includes(lower)
        ) {
          pushKw(word);
        }
      }
    }
  }

  return keywords.slice(0, 14);
}

function buildScriptExcerpt(
  script: string,
  maxLines: number,
): { excerpt: string; truncated: boolean; totalLines: number } {
  const normalized = script.replace(/\r\n/g, "\n").trimEnd();
  const lines = normalized.split("\n");
  if (lines.length <= maxLines) {
    return { excerpt: normalized, truncated: false, totalLines: lines.length };
  }
  return {
    excerpt: `${lines.slice(0, maxLines).join("\n")}\n# ... (全 ${lines.length} 行中 先頭 ${maxLines} 行を抜粋)`,
    truncated: true,
    totalLines: lines.length,
  };
}

/**
 * Generates a structured, copy-ready Markdown "Unified Style Bible" from 2–5 reference assets
 * so creators can instruct AI tools to match consistent visual taste, quality benchmarks, and
 * technical script/format guidelines across an entire series.
 */
export function buildMultiAssetStyleBible(
  rawEntries: readonly AssetLibraryEntryDto_Serialize[],
  options: MultiAssetStyleBibleOptions = {},
): MultiAssetStyleBibleResult {
  const entries = rawEntries.slice(0, 5);
  const format: StyleBibleFormat = options.format ?? "standard";
  const targetTheme = (options.targetTheme ?? "").trim();
  const maxScriptLines = options.maxScriptExcerptLines ?? (format === "compact" ? 8 : 18);
  const citations: StyleBibleSourceCitation[] = (options.worldBibleCitations ?? []).map((item) => ({
    ...item,
    rules: [...item.rules],
    matchedSampleRoles: item.matchedSampleRoles ? [...item.matchedSampleRoles] : undefined,
  }));

  if (entries.length === 0) {
    return {
      markdown:
        "# 【Shitateya 統一スタイルバイブル】\n\nお手本素材を 2 件以上選択すると、統一テイスト・品質基準の制作指示書が自動生成されます。",
      format,
      targetTheme,
      referenceCount: 0,
      referenceIds: [],
      referenceTitles: [],
      averageRating: 0,
      minRating: 0,
      maxRating: 0,
      commonTags: [],
      allTags: [],
      kinds: [],
      scriptLanguages: [],
      fileExtensions: [],
      englishKeywords: [],
      citations,
    };
  }

  const ratings = entries.map((e) => e.recipe.rating);
  const averageRating = Number(
    (ratings.reduce((sum, r) => sum + r, 0) / ratings.length).toFixed(1),
  );
  const minRating = Math.min(...ratings);
  const maxRating = Math.max(...ratings);

  // Common tags across ALL selected entries, plus ranked union of all tags
  const tagCounts = extractTopLibraryTags(entries, 0);
  const commonTags = tagCounts
    .filter((item) => item.count === entries.length)
    .map((item) => item.tag);
  const allTags = tagCounts.map((item) => item.tag);

  const kinds = Array.from(new Set(entries.map((e) => e.kind)));
  const kindLabels = kinds.map((k) => ASSET_KIND_META[k].labelJa);

  const scriptLanguages = Array.from(
    new Set(
      entries.filter((e) => hasNonEmptyScript(e)).map((e) => resolveScriptLanguage(e) ?? "python"),
    ),
  );
  const fileExtensions = Array.from(new Set(entries.map((e) => extractFileExtension(e))));
  const englishKeywords = collectEnglishKeywords(entries);

  const lines: string[] = [];

  if (format === "compact") {
    lines.push("# 【Shitateya 統一制作指示書（コンパクト版）】");
    lines.push(
      targetTheme
        ? `- **新規制作テーマ**: ${targetTheme}`
        : "- **新規制作テーマ**: 以下のお手本素材群と同一シリーズ・同品質基準の新規素材",
    );
    lines.push(
      `- **参照お手本 (${entries.length}件)**: 平均 ★${averageRating}/5（★${minRating}〜★${maxRating}） / 種別: ${kindLabels.join("・")} / 推奨形式: ${fileExtensions.join(", ")}`,
    );
    lines.push(
      `- **共通タグ**: ${commonTags.length > 0 ? commonTags.map((t) => `#${t}`).join(" ") : "なし（横断参照）"} / **主要タグ**: ${allTags
        .slice(0, 8)
        .map((t) => `#${t}`)
        .join(" ")}`,
    );
    lines.push(
      `- **スクリプト・生成指針**: 言語 ${scriptLanguages.length > 0 ? scriptLanguages.join(", ") : "プロンプトベース"} / 出力形式 ${fileExtensions.join(" / ")}`,
    );
    lines.push("", "## お手本素材ごとのテイスト＆品質基準");
    entries.forEach((entry, idx) => {
      const ext = extractFileExtension(entry);
      const geo = entry.geometry ? ` [${formatCompactGeometryBadge(entry.geometry)}]` : "";
      lines.push(
        `${idx + 1}. **${entry.title}** (★${entry.recipe.rating}/5 · ${ASSET_KIND_META[entry.kind].labelJa} · ${ext}${geo})`,
      );
      if (entry.recipe.styleSummary.trim()) {
        lines.push(`   - テイスト: ${entry.recipe.styleSummary.trim()}`);
      }
      if (entry.recipe.qualityNotes.trim()) {
        lines.push(`   - 品質基準: ${entry.recipe.qualityNotes.trim()}`);
      }
      if (entry.recipe.prompt?.trim()) {
        lines.push(`   - プロンプト要点: ${truncateText(entry.recipe.prompt, 140)}`);
      }
      if (hasNonEmptyScript(entry) && entry.recipe.script) {
        const lang = resolveScriptLanguage(entry) ?? "python";
        const { excerpt } = buildScriptExcerpt(entry.recipe.script, maxScriptLines);
        lines.push(`   - 生成スクリプト指針 (${lang}):`);
        lines.push(`\`\`\`${lang}`, excerpt, "```");
      }
    });
    if (citations.length > 0) {
      lines.push("", "## 根拠となる設定資料（出典・守るべき決まり）");
      citations.forEach((cite, idx) => {
        const disambig = cite.disambiguationTag?.trim()
          ? `（${cite.disambiguationTag.trim()}）`
          : "";
        const roles =
          cite.matchedSampleRoles && cite.matchedSampleRoles.length > 0
            ? ` · 役割: ${cite.matchedSampleRoles.join(" / ")}`
            : "";
        lines.push(
          `${idx + 1}. **${cite.title}${disambig}** [${cite.kindLabelJa} · ${cite.scopeLabelJa} · 出典ID: \`${cite.entryId}\`${roles}]`,
        );
        if (cite.summary.trim()) {
          lines.push(`   - 要点: ${cite.summary.trim()}`);
        }
        for (const rule of cite.rules) {
          if (rule.trim()) {
            lines.push(`   - 決まり: ${rule.trim()}`);
          }
        }
      });
    }
    lines.push(
      "",
      "## AI への統一指示",
      `- スケール感・質感（粗さ/金属度/透過）・ライティング温度・ディテール密度を上記 ${entries.length} 件のお手本群に完全に揃えてください。`,
      `- 仕上がりは最低 ★${minRating}/5（目標 ★${maxRating}/5）水準とし、推奨形式（${fileExtensions.join(" / ")}）で書き出し・再現可能なスクリプトまたはプロンプト控えを添えてください。`,
    );
  } else {
    lines.push("# 【Shitateya 統一スタイルバイブル / Unified Style Bible】");
    lines.push(
      "以下のお手本素材群と同一のシリーズ世界観・質感テイスト・品質基準に揃え、新しい素材を制作してください。",
    );
    lines.push("");
    lines.push("## 1. 新規制作テーマ / Target Asset");
    lines.push(
      targetTheme
        ? `- **制作テーマ**: ${targetTheme}`
        : "- **制作テーマ**: （未指定 — お手本素材群と同一シリーズとして自然に並ぶ新規バリエーションを制作）",
    );
    lines.push(`- **参照お手本数**: ${entries.length} 件（種別: ${kindLabels.join(" / ")}）`);
    lines.push(
      `- **目標品質水準**: 平均 ★${averageRating}/5（下限 ★${minRating} / 最高 ★${maxRating}）`,
    );
    lines.push(`- **推奨ファイル形式**: ${fileExtensions.join(", ")}`);
    if (scriptLanguages.length > 0) {
      lines.push(`- **標準生成スクリプト言語**: ${scriptLanguages.join(", ")}`);
    }

    lines.push("", "## 2. 共通する世界観・テイスト要約＆キーワード / Visual Direction");
    lines.push(
      `- **共通タグ**: ${
        commonTags.length > 0
          ? commonTags.map((t) => `#${t}`).join(" ")
          : "（全件一致タグなし — 以下の横断タグを統合基準とする）"
      }`,
    );
    if (allTags.length > 0) {
      lines.push(`- **参照タグ一覧**: ${allTags.map((t) => `#${t}`).join(" ")}`);
    }
    if (englishKeywords.length > 0) {
      lines.push(`- **English Style Keywords**: ${englishKeywords.join(", ")}`);
    }
    lines.push("");
    entries.forEach((entry, idx) => {
      const styleText = entry.recipe.styleSummary.trim() || "（テイスト要約未記入）";
      lines.push(
        `- **お手本 ${idx + 1}: ${entry.title}**（${ASSET_KIND_META[entry.kind].labelJa} / ★${entry.recipe.rating}）: ${styleText}`,
      );
    });

    lines.push("", "## 3. 品質ベンチマーク基準 / Quality Benchmarks");
    entries.forEach((entry, idx) => {
      const ext = extractFileExtension(entry);
      const notes = entry.recipe.qualityNotes.trim() || "（品質メモ未記入）";
      lines.push(
        `### ${idx + 1}. ${entry.title}（★${entry.recipe.rating}/5 · ${entry.originalFilename} · ${ext}）`,
      );
      if (entry.geometry) {
        lines.push(
          `- **3D 仕様基準**: ${entry.geometry.format.toUpperCase()} / ${entry.geometry.vertexCount.toLocaleString("ja-JP")} 頂点 / ${entry.geometry.triangleCount.toLocaleString("ja-JP")} 三角形 / マテリアル ${entry.geometry.materialCount} / 寸法 ${formatGeometryBounds(entry.geometry.boundsSize)} / テクスチャ ${entry.geometry.hasTextures ? "あり" : "なし"}`,
        );
      }
      lines.push(`- **品質メモ**: ${notes}`);
      if (entry.usedInProjects.length > 0) {
        lines.push(`- **採用実績**: ${entry.usedInProjects.join(" / ")}`);
      }
    });

    lines.push("", "## 4. 生成スクリプト・プロンプト共通ルール＆抜粋 / Script & Prompt Guidelines");
    lines.push(
      `- **共通フォーマット指針**: 出力拡張子は ${fileExtensions.join(" / ")} を基準とし、${
        scriptLanguages.length > 0
          ? `${scriptLanguages.join(" / ")} で再現可能な手続き型スクリプト構成`
          : "再現性の高い構造化プロンプト構成"
      } を踏襲すること。`,
    );

    const promptEntries = entries.filter((e) => Boolean(e.recipe.prompt?.trim()));
    if (promptEntries.length > 0) {
      lines.push("", "### 参考プロンプト抜粋");
      for (const entry of promptEntries) {
        lines.push(`- **${entry.title}**: ${entry.recipe.prompt?.trim()}`);
      }
    }

    const scriptEntries = entries.filter((e) => hasNonEmptyScript(e) && Boolean(e.recipe.script));
    if (scriptEntries.length > 0) {
      lines.push("", "### 参考生成スクリプト抜粋");
      for (const entry of scriptEntries) {
        const lang = resolveScriptLanguage(entry) ?? "python";
        const { excerpt, totalLines } = buildScriptExcerpt(
          entry.recipe.script ?? "",
          maxScriptLines,
        );
        lines.push(`#### ${entry.title}（${lang} · 全 ${totalLines} 行）`);
        lines.push(`\`\`\`${lang}`, excerpt, "```");
      }
    }

    lines.push("", "## 5. AI への明示的な統一制作指示 / Consistency Checklist");
    lines.push(
      `- **スケール感と造形比率**: お手本群の寸法比・分割精度（面取り・回転体セグメント数）を基準にし、シリーズ内で並べても違和感のない実寸プロポーションに統一すること。`,
    );
    lines.push(
      `- **質感・マテリアル・色温度**: お手本群に記載された粗さ（roughness）・金属度（metallic）・透過率・カラーパレット（暖色/寒色バランス）を踏襲すること。`,
    );
    lines.push(
      `- **ライティングと合成耐性**: ハイライトの白飛び・細部モアレ・接地影の浮きを避け、動画／静止画の合成キャンバス上で即座に馴染む視認性を確保すること。`,
    );
    lines.push(
      `- **クオリティ下限と納品物**: 最低 ★${minRating}/5・目標 ★${maxRating}/5 水準を満たし、${fileExtensions.join(" / ")} 形式の成果物とあわせて、Shitateya 共有素材ライブラリーへ再登録できる生成スクリプトまたはプロンプト・品質メモを出力すること。`,
    );

    if (citations.length > 0) {
      lines.push(
        "",
        "## 6. 根拠となる設定資料（出典・守るべき決まり） / Source World Bible Citations",
      );
      citations.forEach((cite, idx) => {
        const disambig = cite.disambiguationTag?.trim()
          ? `（${cite.disambiguationTag.trim()}）`
          : "";
        const roles =
          cite.matchedSampleRoles && cite.matchedSampleRoles.length > 0
            ? ` / 紐づけ役割: ${cite.matchedSampleRoles.join("・")}`
            : "";
        lines.push(
          `### ${idx + 1}. ${cite.title}${disambig}（${cite.kindLabelJa} · ${cite.scopeLabelJa} · 出典ID: \`${cite.entryId}\`${roles}）`,
        );
        if (cite.summary.trim()) {
          lines.push(`- **要点**: ${cite.summary.trim()}`);
        }
        if (cite.rules.length > 0) {
          for (const rule of cite.rules) {
            if (rule.trim()) {
              lines.push(`- **決まり**: ${rule.trim()}`);
            }
          }
        }
      });
    }
  }

  return {
    markdown: lines.join("\n"),
    format,
    targetTheme,
    referenceCount: entries.length,
    referenceIds: entries.map((e) => e.id),
    referenceTitles: entries.map((e) => e.title),
    averageRating,
    minRating,
    maxRating,
    commonTags,
    allTags,
    kinds,
    scriptLanguages,
    fileExtensions,
    englishKeywords,
    citations,
  };
}
