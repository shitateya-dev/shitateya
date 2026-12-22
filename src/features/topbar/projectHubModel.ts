import type { ProjectAspectPresetId } from "../../app/studioTypes";
import type {
  DialogDirsDto_Serialize,
  DialogKindDto,
  DiscoveredProjectFileDto_Serialize,
  ProjectHubSnapshotDto_Serialize,
  RegisteredFolderDto,
  WorkspaceModeDto,
} from "../../generated/bindings";
import { getDeliverableKindLabel, isStandaloneProject } from "../project/seriesProductionModel";

export type ProjectHubFilter =
  | { kind: "all" }
  | { kind: "pinned" }
  | { kind: "standalone" }
  | { kind: "recent" }
  | { kind: "default" }
  | { kind: "folder"; folderId: string }
  | { kind: "series"; seriesId: string };

export type ProjectHubSortOrder = "modified_desc" | "modified_asc" | "title_asc" | "title_desc";

export const PROJECT_HUB_SORT_OPTIONS: readonly {
  readonly id: ProjectHubSortOrder;
  readonly label: string;
}[] = [
  { id: "modified_desc", label: "更新日時の新しい順" },
  { id: "modified_asc", label: "更新日時の古い順" },
  { id: "title_asc", label: "作品名（昇順）" },
  { id: "title_desc", label: "作品名（降順）" },
];

export interface ProjectHubUserMeta {
  readonly pinnedPaths: readonly string[];
  readonly tagsByPath: Readonly<Record<string, readonly string[]>>;
  readonly sortOrder: ProjectHubSortOrder;
}

export interface ProjectHubStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const PROJECT_HUB_META_STORAGE_KEY = "shitateya:projectHubMeta:v1";

export function createEmptyProjectHubMeta(): ProjectHubUserMeta {
  return {
    pinnedPaths: [],
    tagsByPath: {},
    sortOrder: "modified_desc",
  };
}

function isValidSortOrder(value: unknown): value is ProjectHubSortOrder {
  return (
    value === "modified_desc" ||
    value === "modified_asc" ||
    value === "title_asc" ||
    value === "title_desc"
  );
}

function resolveHubStorage(storage?: ProjectHubStorageLike | null): ProjectHubStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return null;
}

/**
 * Loads pinned projects, user tags, and sort order from storage safely.
 * Corrupt JSON or malformed structures gracefully fall back to defaults.
 */
export function loadProjectHubMeta(storage?: ProjectHubStorageLike | null): ProjectHubUserMeta {
  const target = resolveHubStorage(storage);
  if (!target) return createEmptyProjectHubMeta();
  try {
    const raw = target.getItem(PROJECT_HUB_META_STORAGE_KEY);
    if (!raw) return createEmptyProjectHubMeta();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyProjectHubMeta();
    const rec = parsed as Partial<Record<keyof ProjectHubUserMeta, unknown>>;
    const pinnedPaths = Array.isArray(rec.pinnedPaths)
      ? Array.from(
          new Set(
            rec.pinnedPaths
              .filter((p): p is string => typeof p === "string")
              .map((p) => p.trim())
              .filter(Boolean),
          ),
        )
      : [];
    const tagsByPath: Record<string, string[]> = {};
    if (rec.tagsByPath && typeof rec.tagsByPath === "object" && !Array.isArray(rec.tagsByPath)) {
      for (const [k, v] of Object.entries(rec.tagsByPath as Record<string, unknown>)) {
        if (!Array.isArray(v)) continue;
        const cleanTags: string[] = [];
        const seen = new Set<string>();
        for (const t of v) {
          if (typeof t !== "string") continue;
          const trimmed = t.trim();
          const key = trimmed.toLowerCase();
          if (trimmed && !seen.has(key)) {
            seen.add(key);
            cleanTags.push(trimmed);
          }
        }
        if (cleanTags.length > 0) {
          tagsByPath[k] = cleanTags;
        }
      }
    }
    const sortOrder = isValidSortOrder(rec.sortOrder) ? rec.sortOrder : "modified_desc";
    return { pinnedPaths, tagsByPath, sortOrder };
  } catch {
    return createEmptyProjectHubMeta();
  }
}

export function saveProjectHubMeta(
  meta: ProjectHubUserMeta,
  storage?: ProjectHubStorageLike | null,
): void {
  const target = resolveHubStorage(storage);
  if (!target) return;
  try {
    target.setItem(PROJECT_HUB_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

export function togglePinnedProjectPath(
  meta: ProjectHubUserMeta,
  canonicalPath: string,
): ProjectHubUserMeta {
  const trimmed = canonicalPath.trim();
  if (!trimmed) return meta;
  const exists = meta.pinnedPaths.includes(trimmed);
  return {
    ...meta,
    pinnedPaths: exists
      ? meta.pinnedPaths.filter((p) => p !== trimmed)
      : [trimmed, ...meta.pinnedPaths],
  };
}

export function addProjectHubTag(
  meta: ProjectHubUserMeta,
  canonicalPath: string,
  rawTag: string,
): {
  readonly meta: ProjectHubUserMeta;
  readonly added: boolean;
  readonly rejectedReason: "empty" | "duplicate" | null;
} {
  const trimmedTag = rawTag.trim();
  if (!trimmedTag) {
    return { meta, added: false, rejectedReason: "empty" };
  }
  const existing = meta.tagsByPath[canonicalPath] ?? [];
  const lower = trimmedTag.toLowerCase();
  if (existing.some((tag) => tag.trim().toLowerCase() === lower)) {
    return { meta, added: false, rejectedReason: "duplicate" };
  }
  return {
    meta: {
      ...meta,
      tagsByPath: {
        ...meta.tagsByPath,
        [canonicalPath]: [...existing, trimmedTag],
      },
    },
    added: true,
    rejectedReason: null,
  };
}

export function removeProjectHubTag(
  meta: ProjectHubUserMeta,
  canonicalPath: string,
  tagToRemove: string,
): ProjectHubUserMeta {
  const existing = meta.tagsByPath[canonicalPath];
  if (!existing) return meta;
  const targetLower = tagToRemove.trim().toLowerCase();
  const next = existing.filter((tag) => tag.trim().toLowerCase() !== targetLower);
  if (next.length === existing.length) return meta;
  const nextTagsByPath: Record<string, readonly string[]> = { ...meta.tagsByPath };
  if (next.length === 0) {
    delete nextTagsByPath[canonicalPath];
  } else {
    nextTagsByPath[canonicalPath] = next;
  }
  return {
    ...meta,
    tagsByPath: nextTagsByPath,
  };
}

export type ProjectTemplateTargetView = "timeline" | "photo" | "audio";

export interface ProjectQuickStartTemplate {
  readonly id: string;
  readonly label: string;
  readonly specLabel: string;
  readonly defaultTitle: string;
  readonly aspectPresetId: ProjectAspectPresetId;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly workspace: WorkspaceModeDto;
  readonly targetView: ProjectTemplateTargetView;
}

export const PROJECT_QUICK_START_TEMPLATES: readonly ProjectQuickStartTemplate[] = [
  {
    id: "youtube_16_9",
    label: "YouTube 横型",
    specLabel: "1920×1080 · 30fps",
    defaultTitle: "YouTube本編",
    aspectPresetId: "landscape_16_9",
    width: 1920,
    height: 1080,
    fps: 30,
    workspace: "timeline",
    targetView: "timeline",
  },
  {
    id: "shorts_9_16",
    label: "ショート縦型",
    specLabel: "1080×1920 · 30fps",
    defaultTitle: "ショート縦動画",
    aspectPresetId: "vertical_9_16",
    width: 1080,
    height: 1920,
    fps: 30,
    workspace: "timeline",
    targetView: "timeline",
  },
  {
    id: "anime_24fps",
    label: "アニメ作画",
    specLabel: "1920×1080 · 24fps",
    defaultTitle: "アニメカット",
    aspectPresetId: "landscape_16_9",
    width: 1920,
    height: 1080,
    fps: 24,
    workspace: "timeline",
    targetView: "timeline",
  },
  {
    id: "sns_square_1_1",
    label: "SNS 正方形",
    specLabel: "1080×1080 · 写真/合成",
    defaultTitle: "SNS正方形バナー",
    aspectPresetId: "square_1_1",
    width: 1080,
    height: 1080,
    fps: 30,
    workspace: "photo",
    targetView: "photo",
  },
  {
    id: "audio_master_48k",
    label: "音声仕上げ",
    specLabel: "48kHz · 音声スタジオ",
    defaultTitle: "音声マスタリング",
    aspectPresetId: "landscape_16_9",
    width: 1920,
    height: 1080,
    fps: 30,
    workspace: "timeline",
    targetView: "audio",
  },
];

export function getProjectQuickStartTemplate(templateId: string): ProjectQuickStartTemplate | null {
  return PROJECT_QUICK_START_TEMPLATES.find((item) => item.id === templateId) ?? null;
}

export const DEFAULT_BROWSER_PROJECTS_DIR = "~/Documents/Shitateya/Projects";

export function extractParentDirectory(filePath: string): string | null {
  const trimmed = filePath.trim();
  if (!trimmed) return null;
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash <= 0) return null;
  return trimmed.slice(0, lastSlash);
}

export function joinPathWithFilename(dir: string, filename: string): string {
  const cleanDir = dir.trim().replace(/[\\/]+$/, "");
  const cleanFile = filename.trim().replace(/^[\\/]+/, "");
  if (!cleanDir) return cleanFile;
  const sep = cleanDir.includes("\\") && !cleanDir.includes("/") ? "\\" : "/";
  return `${cleanDir}${sep}${cleanFile}`;
}

export function hasDirectoryComponent(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  return trimmed.includes("/") || trimmed.includes("\\");
}

export function sanitizeProjectFileStem(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/\.sht$/i, "")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 80);
  return cleaned || "untitled-project";
}

export function filterProjectHubEntries(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  filter: ProjectHubFilter,
  rawQuery: string,
  meta?: ProjectHubUserMeta,
): DiscoveredProjectFileDto_Serialize[] {
  const query = rawQuery.trim().toLowerCase();
  const pinnedSet = new Set(meta?.pinnedPaths ?? []);
  return projects.filter((item) => {
    if (filter.kind === "pinned" && !pinnedSet.has(item.canonicalPath)) return false;
    if (filter.kind === "standalone" && !isStandaloneProject(item.productionContext)) return false;
    if (filter.kind === "recent" && !item.isRecent) return false;
    if (filter.kind === "default" && item.sourceKind !== "default_folder") return false;
    if (filter.kind === "folder" && item.sourceFolderId !== filter.folderId) return false;
    if (filter.kind === "series" && item.productionContext?.seriesId !== filter.seriesId) {
      return false;
    }
    if (!query) return true;
    const ctx = item.productionContext;
    const epNumText =
      ctx?.episodeNumber != null ? `第${ctx.episodeNumber}話 ep${ctx.episodeNumber}` : "";
    const deliverableLabel = getDeliverableKindLabel(ctx?.deliverableKind);
    const userTags = meta?.tagsByPath[item.canonicalPath] ?? [];
    const haystack = [
      item.title,
      item.fileName,
      item.sourceFolderLabel,
      item.parentDisplayPath,
      item.relativePath,
      item.path,
      ctx?.seriesTitle ?? "",
      ctx?.episodeTitle ?? "",
      epNumText,
      deliverableLabel,
      ...userTags,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

function safeModifiedTimestamp(item: DiscoveredProjectFileDto_Serialize): number {
  if (typeof item.modifiedUnixSecs === "number" && Number.isFinite(item.modifiedUnixSecs)) {
    return item.modifiedUnixSecs * 1000;
  }
  const parsed = Date.parse(item.modifiedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Sorts project hub entries deterministically while always keeping pinned projects at the top.
 */
export function sortProjectHubEntries(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  sortOrder: ProjectHubSortOrder,
  pinnedPaths: readonly string[] = [],
): DiscoveredProjectFileDto_Serialize[] {
  const pinnedSet = new Set(pinnedPaths);
  return [...projects].sort((a, b) => {
    const aPinned = pinnedSet.has(a.canonicalPath) ? 0 : 1;
    const bPinned = pinnedSet.has(b.canonicalPath) ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;

    if (sortOrder === "title_asc" || sortOrder === "title_desc") {
      const cmp = a.title.localeCompare(b.title, "ja");
      if (cmp !== 0) return sortOrder === "title_asc" ? cmp : -cmp;
      return a.canonicalPath.localeCompare(b.canonicalPath, "ja");
    }

    const diff = safeModifiedTimestamp(a) - safeModifiedTimestamp(b);
    if (diff !== 0) return sortOrder === "modified_asc" ? diff : -diff;
    return a.canonicalPath.localeCompare(b.canonicalPath, "ja");
  });
}

/**
 * Creates a non-destructive duplicate entry with a unique Japanese title and file stem
 * that never collides with existing entries in the hub.
 */
export function buildDuplicatedProjectEntry(
  source: DiscoveredProjectFileDto_Serialize,
  existingProjects: readonly DiscoveredProjectFileDto_Serialize[],
  options?: { readonly nowIso?: string },
): DiscoveredProjectFileDto_Serialize {
  const existingPathsLower = new Set(existingProjects.map((p) => p.canonicalPath.toLowerCase()));
  const existingTitlesLower = new Set(existingProjects.map((p) => p.title.trim().toLowerCase()));

  const baseTitle = source.title.trim().replace(/のコピー(?:\s+\d+)?$/, "") || "無題の作品";
  let dupTitle = `${baseTitle}のコピー`;
  let titleCounter = 2;
  while (existingTitlesLower.has(dupTitle.toLowerCase())) {
    dupTitle = `${baseTitle}のコピー ${titleCounter}`;
    titleCounter += 1;
  }

  const baseStem = sanitizeProjectFileStem(source.fileName).replace(/-copy(?:-\d+)?$/i, "");
  const parentDir = extractParentDirectory(source.path) ?? DEFAULT_BROWSER_PROJECTS_DIR;
  let dupFileName = `${baseStem}-copy.sht`;
  let dupPath = joinPathWithFilename(parentDir, dupFileName);
  let fileCounter = 2;
  while (existingPathsLower.has(dupPath.toLowerCase())) {
    dupFileName = `${baseStem}-copy-${fileCounter}.sht`;
    dupPath = joinPathWithFilename(parentDir, dupFileName);
    fileCounter += 1;
  }

  const relParent = extractParentDirectory(source.relativePath);
  const dupRelativePath = relParent ? joinPathWithFilename(relParent, dupFileName) : dupFileName;
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const parsedMs = Date.parse(nowIso);

  return {
    ...source,
    title: dupTitle,
    fileName: dupFileName,
    path: dupPath,
    canonicalPath: dupPath,
    relativePath: dupRelativePath,
    isLastOpened: false,
    isRecent: true,
    lastOpenedAt: nowIso,
    modifiedAt: nowIso,
    modifiedUnixSecs: Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : 0,
  };
}

export function computeDuplicateFileNames(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
): Set<string> {
  const counts = new Map<string, number>();
  for (const item of projects) {
    const key = item.fileName.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) duplicates.add(key);
  }
  return duplicates;
}

export function formatProjectModifiedLabel(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso || "—";
  }
  const date = new Date(parsed);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${y}/${m}/${d} ${hh}:${mm}`;
}

export function countProjectsForFilter(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
  filter: ProjectHubFilter,
  meta?: ProjectHubUserMeta,
): number {
  return filterProjectHubEntries(projects, filter, "", meta).length;
}

export function getDialogDirFromMap(
  dirs: DialogDirsDto_Serialize,
  kind: DialogKindDto,
): string | null {
  switch (kind) {
    case "project_open":
      return dirs.projectOpen;
    case "project_save":
      return dirs.projectSave;
    case "media_import":
      return dirs.mediaImport;
    case "export_output":
      return dirs.exportOutput;
  }
}

export function setDialogDirInMap(
  dirs: DialogDirsDto_Serialize,
  kind: DialogKindDto,
  dir: string,
): DialogDirsDto_Serialize {
  const cleaned = dir.trim() || null;
  return {
    ...dirs,
    projectOpen: kind === "project_open" ? cleaned : dirs.projectOpen,
    projectSave: kind === "project_save" ? cleaned : dirs.projectSave,
    mediaImport: kind === "media_import" ? cleaned : dirs.mediaImport,
    exportOutput: kind === "export_output" ? cleaned : dirs.exportOutput,
  };
}

export function inferFolderLabelFromPath(path: string, customLabel?: string | null): string {
  const trimmedLabel = customLabel?.trim();
  if (trimmedLabel) return trimmedLabel;
  const clean = path.trim().replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || "案件フォルダ";
}

/**
 * Demo seed used strictly when `?demo=project-hub` is requested in browser preview
 * so multi-folder discovery, 6 automated ad proposals, and same-name disambiguation
 * can be visually verified end-to-end.
 */
export function buildDemoProjectHubSnapshot(): ProjectHubSnapshotDto_Serialize {
  const defaultDir = "/Users/studio/Documents/Shitateya/Projects";
  const clientADir = "/Users/studio/repos/client-a-spring-campaign";
  const clientBDir = "/Users/studio/repos/client-b-brand-launch";

  const registeredFolders: RegisteredFolderDto[] = [
    {
      id: "folder_client_a",
      label: "Client A 春キャンペーン (Git)",
      path: clientADir,
      addedAt: "2026-12-20T09:00:00Z",
    },
    {
      id: "folder_client_b",
      label: "Client B 新商品ローンチ",
      path: clientBDir,
      addedAt: "2026-12-21T11:30:00Z",
    },
  ];

  const lastOpenedPath = `${clientADir}/spring/banners/banner.sht`;

  const projects: DiscoveredProjectFileDto_Serialize[] = [
    {
      path: lastOpenedPath,
      canonicalPath: lastOpenedPath,
      fileName: "banner.sht",
      title: "春セール広告（メイン縦型）",
      width: 1080,
      height: 1920,
      fps: 30,
      layerCount: 6,
      clipCount: 3,
      modifiedAt: "2026-12-22T07:35:00Z",
      modifiedUnixSecs: 1797924900,
      sourceKind: "registered_folder",
      sourceFolderId: "folder_client_a",
      sourceFolderLabel: "Client A 春キャンペーン (Git)",
      sourceFolderPath: clientADir,
      relativePath: "spring/banners/banner.sht",
      parentDisplayPath: "Client A 春キャンペーン (Git) / spring/banners",
      isRecent: true,
      isLastOpened: true,
      lastOpenedAt: "2026-12-22T07:35:00Z",
    },
    {
      path: `${clientBDir}/spring/banners/banner.sht`,
      canonicalPath: `${clientBDir}/spring/banners/banner.sht`,
      fileName: "banner.sht",
      title: "春セール広告（正方形LP用）",
      width: 1080,
      height: 1080,
      fps: 30,
      layerCount: 4,
      clipCount: 1,
      modifiedAt: "2026-12-22T07:20:00Z",
      modifiedUnixSecs: 1797924000,
      sourceKind: "registered_folder",
      sourceFolderId: "folder_client_b",
      sourceFolderLabel: "Client B 新商品ローンチ",
      sourceFolderPath: clientBDir,
      relativePath: "spring/banners/banner.sht",
      parentDisplayPath: "Client B 新商品ローンチ / spring/banners",
      isRecent: true,
      isLastOpened: false,
      lastOpenedAt: "2026-12-22T06:50:00Z",
    },
    {
      path: `${defaultDir}/ad-plan-1.sht`,
      canonicalPath: `${defaultDir}/ad-plan-1.sht`,
      fileName: "ad-plan-1.sht",
      title: "広告案1_価格訴求インパクト",
      width: 1080,
      height: 1920,
      fps: 30,
      layerCount: 5,
      clipCount: 2,
      modifiedAt: "2026-12-22T07:10:00Z",
      modifiedUnixSecs: 1797923400,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "ad-plan-1.sht",
      parentDisplayPath: "既定の保存先",
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
    },
    {
      path: `${defaultDir}/ad-plan-2.sht`,
      canonicalPath: `${defaultDir}/ad-plan-2.sht`,
      fileName: "ad-plan-2.sht",
      title: "広告案2_利用シーンストーリー",
      width: 1080,
      height: 1920,
      fps: 30,
      layerCount: 4,
      clipCount: 4,
      modifiedAt: "2026-12-22T07:08:00Z",
      modifiedUnixSecs: 1797923280,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "ad-plan-2.sht",
      parentDisplayPath: "既定の保存先",
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
    },
    {
      path: `${defaultDir}/ad-plan-3.sht`,
      canonicalPath: `${defaultDir}/ad-plan-3.sht`,
      fileName: "ad-plan-3.sht",
      title: "広告案3_比較チャート訴求",
      width: 1080,
      height: 1080,
      fps: 30,
      layerCount: 7,
      clipCount: 0,
      modifiedAt: "2026-12-22T07:05:00Z",
      modifiedUnixSecs: 1797923100,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "ad-plan-3.sht",
      parentDisplayPath: "既定の保存先",
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
    },
    {
      path: `${defaultDir}/ad-plan-4.sht`,
      canonicalPath: `${defaultDir}/ad-plan-4.sht`,
      fileName: "ad-plan-4.sht",
      title: "広告案4_お客様の声スライド",
      width: 1920,
      height: 1080,
      fps: 30,
      layerCount: 3,
      clipCount: 5,
      modifiedAt: "2026-12-22T07:02:00Z",
      modifiedUnixSecs: 1797922920,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "ad-plan-4.sht",
      parentDisplayPath: "既定の保存先",
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
    },
    {
      path: `${defaultDir}/ad-plan-5.sht`,
      canonicalPath: `${defaultDir}/ad-plan-5.sht`,
      fileName: "ad-plan-5.sht",
      title: "広告案5_期間限定カウントダウン",
      width: 1080,
      height: 1920,
      fps: 60,
      layerCount: 6,
      clipCount: 3,
      modifiedAt: "2026-12-22T07:00:00Z",
      modifiedUnixSecs: 1797922800,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "ad-plan-5.sht",
      parentDisplayPath: "既定の保存先",
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
    },
    {
      path: `${defaultDir}/ad-plan-6.sht`,
      canonicalPath: `${defaultDir}/ad-plan-6.sht`,
      fileName: "ad-plan-6.sht",
      title: "広告案6_SNSカルーセル表紙",
      width: 1200,
      height: 628,
      fps: 30,
      layerCount: 5,
      clipCount: 0,
      modifiedAt: "2026-12-22T06:58:00Z",
      modifiedUnixSecs: 1797922680,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "ad-plan-6.sht",
      parentDisplayPath: "既定の保存先",
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
    },
  ];

  return {
    defaultProjectsDir: defaultDir,
    defaultProjectsDirIsCustom: false,
    registeredFolders,
    recentProjects: [
      {
        path: lastOpenedPath,
        title: "春セール広告（メイン縦型）",
        lastOpenedAt: "2026-12-22T07:35:00Z",
      },
      {
        path: `${clientBDir}/spring/banners/banner.sht`,
        title: "春セール広告（正方形LP用）",
        lastOpenedAt: "2026-12-22T06:50:00Z",
      },
    ],
    lastOpenedProjectPath: lastOpenedPath,
    dialogDirs: {
      projectOpen: defaultDir,
      projectSave: "/Users/studio/Desktop/OneOffExports",
      mediaImport: "/Users/studio/Pictures/2026-Shoot",
      exportOutput: "/Users/studio/Movies/Deliveries",
    },
    projects,
    series: [],
  };
}
