import type {
  DiscoveredProjectFileDto_Serialize,
  ProductionDeliverableKindDto,
  ProjectHubSnapshotDto_Serialize,
  ProjectProductionContextDto_Serialize,
  RegisteredFolderDto,
  SeriesEpisodeRecordDto,
  SeriesRecordDto,
} from "../../generated/bindings";

export interface DeliverableKindOption {
  kind: ProductionDeliverableKindDto;
  label: string;
  shortLabel: string;
}

export const SERIES_DELIVERABLE_OPTIONS: readonly DeliverableKindOption[] = [
  { kind: "main", label: "本編", shortLabel: "本編" },
  { kind: "trailer", label: "予告", shortLabel: "予告" },
  { kind: "teaser", label: "特報", shortLabel: "特報" },
  { kind: "digest", label: "総集編", shortLabel: "総集編" },
  { kind: "bonus", label: "特典", shortLabel: "特典" },
];

export function getDeliverableKindLabel(kind?: ProductionDeliverableKindDto | null): string {
  switch (kind) {
    case "main":
      return "本編";
    case "trailer":
      return "予告";
    case "teaser":
      return "特報";
    case "digest":
      return "総集編";
    case "bonus":
      return "特典";
    default:
      return "単発";
  }
}

export function getDeliverableSortRank(kind?: ProductionDeliverableKindDto | null): number {
  switch (kind) {
    case "main":
      return 0;
    case "trailer":
      return 1;
    case "teaser":
      return 2;
    case "digest":
      return 3;
    case "bonus":
      return 4;
    default:
      return 5;
  }
}

export function getDeliverableBadgeClass(kind?: ProductionDeliverableKindDto | null): string {
  switch (kind) {
    case "main":
      return "border-emerald-500/45 bg-emerald-500/15 text-[var(--badge-main-fg)]";
    case "trailer":
      return "border-amber-500/50 bg-amber-500/15 text-[var(--badge-trailer-fg)]";
    case "teaser":
      return "border-violet-500/45 bg-violet-500/15 text-[var(--badge-teaser-fg)]";
    case "digest":
      return "border-cyan-500/45 bg-cyan-500/15 text-[var(--badge-digest-fg)]";
    case "bonus":
      return "border-rose-500/45 bg-rose-500/15 text-[var(--badge-bonus-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";
  }
}

export function isStandaloneProject(ctx?: ProjectProductionContextDto_Serialize | null): boolean {
  return !ctx?.seriesId;
}

export function canShareSeriesSettings(
  left?: ProjectProductionContextDto_Serialize | null,
  right?: ProjectProductionContextDto_Serialize | null,
): boolean {
  if (!left || !right) return false;
  if (!left.seriesId || !right.seriesId || left.seriesId !== right.seriesId) return false;
  if (!left.sharedScopeId || !right.sharedScopeId) return false;
  return left.sharedScopeId === right.sharedScopeId;
}

export function formatEpisodeBadgeLabel(
  ctx?: ProjectProductionContextDto_Serialize | null,
): string | null {
  if (!ctx?.seriesId) return null;
  const num = ctx.episodeNumber ?? ctx.episodeOrder;
  const title = ctx.episodeTitle?.trim();
  if (num != null && title) {
    return `第${num}話 · ${title}`;
  }
  if (num != null) {
    return `第${num}話`;
  }
  if (title) {
    return title;
  }
  return "話未指定";
}

export function formatTopBarSeriesSummary(ctx?: ProjectProductionContextDto_Serialize | null): {
  seriesTitle: string;
  episodeLabel: string | null;
  deliverableLabel: string;
  deliverableKind: ProductionDeliverableKindDto;
  tooltip: string;
} | null {
  if (!ctx?.seriesId) return null;
  const seriesTitle = ctx.seriesTitle?.trim() || "シリーズ作品";
  const episodeNum = ctx.episodeNumber ?? ctx.episodeOrder;
  const episodeLabel = episodeNum != null ? `第${episodeNum}話` : null;
  const deliverableLabel = getDeliverableKindLabel(ctx.deliverableKind);
  const fullEpisode = formatEpisodeBadgeLabel(ctx) ?? "話未指定";
  const scopeText = ctx.sharedScopeId
    ? `共有範囲: ${seriesTitle} のみ（別案件・単発とは分離）`
    : "共有範囲: 個別（シリーズ共有オフ）";
  return {
    seriesTitle,
    episodeLabel,
    deliverableLabel,
    deliverableKind: ctx.deliverableKind,
    tooltip: `${seriesTitle} / ${fullEpisode} [${deliverableLabel}]\n${scopeText}\nクリックしてシリーズ・各話を切り替え`,
  };
}

export function computeDuplicateProjectTitles(
  projects: readonly DiscoveredProjectFileDto_Serialize[],
): Set<string> {
  const counts = new Map<string, number>();
  for (const item of projects) {
    const key = item.title.trim().toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) duplicates.add(key);
  }
  return duplicates;
}

export interface SeriesEpisodeBucket {
  episode: SeriesEpisodeRecordDto;
  projects: DiscoveredProjectFileDto_Serialize[];
}

export interface GroupedSeriesBoard {
  series: SeriesRecordDto;
  episodeBuckets: SeriesEpisodeBucket[];
  unassignedProjects: DiscoveredProjectFileDto_Serialize[];
}

export function groupProjectsBySeriesEpisodes(
  series: SeriesRecordDto,
  projects: readonly DiscoveredProjectFileDto_Serialize[],
): GroupedSeriesBoard {
  const sortedEpisodes = [...series.episodes].sort(
    (a, b) => a.episodeOrder - b.episodeOrder || a.episodeNumber - b.episodeNumber,
  );
  const seriesProjects = projects.filter((item) => item.productionContext?.seriesId === series.id);

  const byEpisodeId = new Map<string, DiscoveredProjectFileDto_Serialize[]>();
  const unassigned: DiscoveredProjectFileDto_Serialize[] = [];

  for (const project of seriesProjects) {
    const epId = project.productionContext?.episodeId;
    if (epId && sortedEpisodes.some((ep) => ep.id === epId)) {
      const list = byEpisodeId.get(epId) ?? [];
      list.push(project);
      byEpisodeId.set(epId, list);
    } else {
      unassigned.push(project);
    }
  }

  const sortWorks = (list: DiscoveredProjectFileDto_Serialize[]) =>
    [...list].sort((a, b) => {
      const rankDiff =
        getDeliverableSortRank(a.productionContext?.deliverableKind) -
        getDeliverableSortRank(b.productionContext?.deliverableKind);
      if (rankDiff !== 0) return rankDiff;
      return (b.modifiedUnixSecs ?? 0) - (a.modifiedUnixSecs ?? 0);
    });

  const episodeBuckets: SeriesEpisodeBucket[] = sortedEpisodes.map((episode) => ({
    episode,
    projects: sortWorks(byEpisodeId.get(episode.id) ?? []),
  }));

  return {
    series,
    episodeBuckets,
    unassignedProjects: sortWorks(unassigned),
  };
}

export function reconcileClientProductionContext(
  ctx: ProjectProductionContextDto_Serialize | undefined,
  seriesList: readonly SeriesRecordDto[],
): ProjectProductionContextDto_Serialize | undefined {
  if (!ctx) return undefined;
  if (!ctx.seriesId) {
    return undefined;
  }
  const matchedSeries = seriesList.find((item) => item.id === ctx.seriesId);
  if (!matchedSeries) return ctx;
  const matchedEpisode = ctx.episodeId
    ? matchedSeries.episodes.find((ep) => ep.id === ctx.episodeId)
    : undefined;
  return {
    ...ctx,
    seriesTitle: matchedSeries.title,
    episodeNumber: matchedEpisode ? matchedEpisode.episodeNumber : ctx.episodeNumber,
    episodeOrder: matchedEpisode ? matchedEpisode.episodeOrder : ctx.episodeOrder,
    episodeTitle: matchedEpisode ? matchedEpisode.title : ctx.episodeTitle,
    sharedScopeId: ctx.sharedScopeId ? matchedSeries.sharedScopeId : null,
  };
}

/**
 * Demo snapshot for `?demo=series-episodes` / `?demo=save-series` / `?demo=series-topbar`
 * showcasing same-title disambiguation (Series A Ep1 Main, Ep1 Trailer, Ep2 Main,
 * Series B, and Standalone client ad + legacy standalone work).
 */
export function buildDemoSeriesHubSnapshot(): ProjectHubSnapshotDto_Serialize {
  const defaultDir = "/Users/studio/Documents/Shitateya/Projects";
  const seriesADir = "/Users/studio/Projects/stardust-series";
  const clientAdDir = "/Users/studio/Projects/client-spot-ads";

  const registeredFolders: RegisteredFolderDto[] = [
    {
      id: "folder_series_a",
      label: "星屑の仕立て屋（連作）",
      path: seriesADir,
      addedAt: "2026-12-18T09:00:00Z",
    },
    {
      id: "folder_client_ads",
      label: "単発クライアント広告",
      path: clientAdDir,
      addedAt: "2026-12-19T14:00:00Z",
    },
  ];

  const series: SeriesRecordDto[] = [
    {
      id: "series_0001",
      title: "星屑の仕立て屋",
      sharedScopeId: "scope_series_0001",
      episodes: [
        {
          id: "ep_0001",
          episodeNumber: 1,
          episodeOrder: 1,
          title: "旅立ちの朝",
          createdAt: "2026-12-18T09:10:00Z",
          updatedAt: "2026-12-22T09:00:00Z",
        },
        {
          id: "ep_0002",
          episodeNumber: 2,
          episodeOrder: 2,
          title: "工房の灯り",
          createdAt: "2026-12-19T10:00:00Z",
          updatedAt: "2026-12-22T09:00:00Z",
        },
      ],
      createdAt: "2026-12-18T09:05:00Z",
      updatedAt: "2026-12-22T09:00:00Z",
    },
    {
      id: "series_0002",
      title: "夜明けのレザークラフト",
      sharedScopeId: "scope_series_0002",
      episodes: [
        {
          id: "ep_0003",
          episodeNumber: 1,
          episodeOrder: 1,
          title: "型紙づくり",
          createdAt: "2026-12-20T11:00:00Z",
          updatedAt: "2026-12-21T15:00:00Z",
        },
      ],
      createdAt: "2026-12-20T11:00:00Z",
      updatedAt: "2026-12-21T15:00:00Z",
    },
  ];

  const ep1MainPath = `${seriesADir}/ep01/spring-release.sht`;
  const ep1TrailerPath = `${seriesADir}/ep01/spring-release-trailer.sht`;
  const ep2MainPath = `${seriesADir}/ep02/spring-release.sht`;
  const seriesBEp1Path = `${defaultDir}/leather-ep01.sht`;
  const standaloneAdPath = `${clientAdDir}/spring-release.sht`;
  const legacyStandalonePath = `${defaultDir}/winter-sale-2025.sht`;

  const projects: DiscoveredProjectFileDto_Serialize[] = [
    {
      path: ep1MainPath,
      canonicalPath: ep1MainPath,
      fileName: "spring-release.sht",
      title: "春の新作",
      width: 1920,
      height: 1080,
      fps: 30,
      layerCount: 8,
      clipCount: 14,
      modifiedAt: "2026-12-22T12:40:00Z",
      modifiedUnixSecs: 1797943200,
      sourceKind: "registered_folder",
      sourceFolderId: "folder_series_a",
      sourceFolderLabel: "星屑の仕立て屋（連作）",
      sourceFolderPath: seriesADir,
      relativePath: "ep01/spring-release.sht",
      parentDisplayPath: "星屑の仕立て屋（連作） / ep01",
      isRecent: true,
      isLastOpened: true,
      lastOpenedAt: "2026-12-22T12:40:00Z",
      productionContext: {
        productionUid: "prod_000001",
        seriesId: "series_0001",
        seriesTitle: "星屑の仕立て屋",
        episodeId: "ep_0001",
        episodeNumber: 1,
        episodeOrder: 1,
        episodeTitle: "旅立ちの朝",
        deliverableKind: "main",
        sharedScopeId: "scope_series_0001",
      },
    },
    {
      path: ep1TrailerPath,
      canonicalPath: ep1TrailerPath,
      fileName: "spring-release-trailer.sht",
      title: "春の新作",
      width: 1920,
      height: 1080,
      fps: 30,
      layerCount: 5,
      clipCount: 6,
      modifiedAt: "2026-12-22T12:25:00Z",
      modifiedUnixSecs: 1797942300,
      sourceKind: "registered_folder",
      sourceFolderId: "folder_series_a",
      sourceFolderLabel: "星屑の仕立て屋（連作）",
      sourceFolderPath: seriesADir,
      relativePath: "ep01/spring-release-trailer.sht",
      parentDisplayPath: "星屑の仕立て屋（連作） / ep01",
      isRecent: true,
      isLastOpened: false,
      lastOpenedAt: "2026-12-22T12:25:00Z",
      productionContext: {
        productionUid: "prod_000002",
        seriesId: "series_0001",
        seriesTitle: "星屑の仕立て屋",
        episodeId: "ep_0001",
        episodeNumber: 1,
        episodeOrder: 1,
        episodeTitle: "旅立ちの朝",
        deliverableKind: "trailer",
        sharedScopeId: "scope_series_0001",
      },
    },
    {
      path: ep2MainPath,
      canonicalPath: ep2MainPath,
      fileName: "spring-release.sht",
      title: "春の新作",
      width: 1920,
      height: 1080,
      fps: 30,
      layerCount: 7,
      clipCount: 11,
      modifiedAt: "2026-12-22T11:50:00Z",
      modifiedUnixSecs: 1797940200,
      sourceKind: "registered_folder",
      sourceFolderId: "folder_series_a",
      sourceFolderLabel: "星屑の仕立て屋（連作）",
      sourceFolderPath: seriesADir,
      relativePath: "ep02/spring-release.sht",
      parentDisplayPath: "星屑の仕立て屋（連作） / ep02",
      isRecent: true,
      isLastOpened: false,
      lastOpenedAt: "2026-12-22T11:50:00Z",
      productionContext: {
        productionUid: "prod_000003",
        seriesId: "series_0001",
        seriesTitle: "星屑の仕立て屋",
        episodeId: "ep_0002",
        episodeNumber: 2,
        episodeOrder: 2,
        episodeTitle: "工房の灯り",
        deliverableKind: "main",
        sharedScopeId: "scope_series_0001",
      },
    },
    {
      path: standaloneAdPath,
      canonicalPath: standaloneAdPath,
      fileName: "spring-release.sht",
      title: "春の新作",
      width: 1080,
      height: 1920,
      fps: 30,
      layerCount: 4,
      clipCount: 3,
      modifiedAt: "2026-12-22T11:15:00Z",
      modifiedUnixSecs: 1797938100,
      sourceKind: "registered_folder",
      sourceFolderId: "folder_client_ads",
      sourceFolderLabel: "単発クライアント広告",
      sourceFolderPath: clientAdDir,
      relativePath: "spring-release.sht",
      parentDisplayPath: "単発クライアント広告",
      isRecent: true,
      isLastOpened: false,
      lastOpenedAt: "2026-12-22T11:15:00Z",
    },
    {
      path: seriesBEp1Path,
      canonicalPath: seriesBEp1Path,
      fileName: "leather-ep01.sht",
      title: "革小物メイキング導入編",
      width: 1920,
      height: 1080,
      fps: 60,
      layerCount: 6,
      clipCount: 9,
      modifiedAt: "2026-12-21T16:20:00Z",
      modifiedUnixSecs: 1797870000,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "leather-ep01.sht",
      parentDisplayPath: "既定の保存先",
      isRecent: false,
      isLastOpened: false,
      lastOpenedAt: null,
      productionContext: {
        productionUid: "prod_000004",
        seriesId: "series_0002",
        seriesTitle: "夜明けのレザークラフト",
        episodeId: "ep_0003",
        episodeNumber: 1,
        episodeOrder: 1,
        episodeTitle: "型紙づくり",
        deliverableKind: "main",
        sharedScopeId: "scope_series_0002",
      },
    },
    {
      path: legacyStandalonePath,
      canonicalPath: legacyStandalonePath,
      fileName: "winter-sale-2025.sht",
      title: "2025年冬セールLP動画（旧形式）",
      width: 1080,
      height: 1080,
      fps: 30,
      layerCount: 3,
      clipCount: 2,
      modifiedAt: "2026-12-20T10:00:00Z",
      modifiedUnixSecs: 1797760800,
      sourceKind: "default_folder",
      sourceFolderId: null,
      sourceFolderLabel: "既定の保存先",
      sourceFolderPath: defaultDir,
      relativePath: "winter-sale-2025.sht",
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
      { path: ep1MainPath, title: "春の新作", lastOpenedAt: "2026-12-22T12:40:00Z" },
      { path: ep1TrailerPath, title: "春の新作", lastOpenedAt: "2026-12-22T12:25:00Z" },
      { path: ep2MainPath, title: "春の新作", lastOpenedAt: "2026-12-22T11:50:00Z" },
      { path: standaloneAdPath, title: "春の新作", lastOpenedAt: "2026-12-22T11:15:00Z" },
    ],
    lastOpenedProjectPath: ep1MainPath,
    dialogDirs: {
      projectOpen: defaultDir,
      projectSave: defaultDir,
      mediaImport: null,
      exportOutput: null,
    },
    projects,
    series,
  };
}
