import type {
  DialogDirsDto_Serialize,
  DialogKindDto,
  DiscoveredProjectFileDto_Serialize,
  ProjectHubSnapshotDto_Serialize,
  RegisteredFolderDto,
} from "../../generated/bindings";
import { getDeliverableKindLabel, isStandaloneProject } from "../project/seriesProductionModel";

export type ProjectHubFilter =
  | { kind: "all" }
  | { kind: "standalone" }
  | { kind: "recent" }
  | { kind: "default" }
  | { kind: "folder"; folderId: string }
  | { kind: "series"; seriesId: string };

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
): DiscoveredProjectFileDto_Serialize[] {
  const query = rawQuery.trim().toLowerCase();
  return projects.filter((item) => {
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
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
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
): number {
  return filterProjectHubEntries(projects, filter, "").length;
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
