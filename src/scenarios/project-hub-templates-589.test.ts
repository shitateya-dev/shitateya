import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { SeriesBoardView } from "../features/project/SeriesBoardView";
import { OpenProjectModal } from "../features/topbar/OpenProjectModal";
import {
  addProjectHubTag,
  buildDemoProjectHubSnapshot,
  buildDuplicatedProjectEntry,
  countProjectsForFilter,
  createEmptyProjectHubMeta,
  filterProjectHubEntries,
  getProjectQuickStartTemplate,
  loadProjectHubMeta,
  PROJECT_HUB_META_STORAGE_KEY,
  PROJECT_HUB_SORT_OPTIONS,
  PROJECT_QUICK_START_TEMPLATES,
  type ProjectHubStorageLike,
  removeProjectHubTag,
  saveProjectHubMeta,
  sortProjectHubEntries,
  togglePinnedProjectPath,
} from "../features/topbar/projectHubModel";
import type { DiscoveredProjectFileDto_Serialize, SeriesRecordDto } from "../generated/bindings";

function createMemoryStorage(): ProjectHubStorageLike & { raw: () => string | null } {
  const map = new Map<string, string>();
  return {
    getItem(key) {
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
    raw() {
      return map.get(PROJECT_HUB_META_STORAGE_KEY) ?? null;
    },
  };
}

function findLegacyContrastIssues(source: string): string[] {
  const hits: string[] = [];
  if (source.includes("hover:bg-black/20")) {
    hits.push("hover:bg-black/20");
  }
  const matches = source.matchAll(/className="[^"]*bg-\[var\(--accent-focus\)\][^"]*"/g);
  for (const m of matches) {
    if (/\btext-white\b/.test(m[0])) {
      hits.push(m[0]);
    }
  }
  return hits;
}

describe("Issue #589: プロジェクトハブ並び替え・ピン留め・タグ整理・複製・用途別テンプレート・配色統一", () => {
  it("並び替え 4 種（更新新旧・名前昇降）が無効日時・同値を含めて決定的かつピン留め優先で動作する", () => {
    const base = buildDemoProjectHubSnapshot().projects.slice(0, 4);
    const items: DiscoveredProjectFileDto_Serialize[] = [
      {
        ...base[0],
        title: "β_プロジェクト",
        modifiedUnixSecs: 200,
        modifiedAt: "2026-12-20T00:00:00Z",
      },
      {
        ...base[1],
        title: "α_プロジェクト",
        modifiedUnixSecs: 100,
        modifiedAt: "2026-12-19T00:00:00Z",
      },
      {
        ...base[2],
        title: "γ_プロジェクト",
        modifiedUnixSecs: Number.NaN,
        modifiedAt: "invalid-date",
      },
      {
        ...base[3],
        title: "α_プロジェクト",
        modifiedUnixSecs: 300,
        modifiedAt: "2026-12-22T00:00:00Z",
      },
    ];

    expect(PROJECT_HUB_SORT_OPTIONS.map((o) => o.id)).toEqual([
      "modified_desc",
      "modified_asc",
      "title_asc",
      "title_desc",
    ]);

    const modDesc = sortProjectHubEntries(items, "modified_desc");
    expect(modDesc[0].modifiedUnixSecs).toBe(300);

    const modAsc = sortProjectHubEntries(items, "modified_asc");
    expect(modAsc[0].title).toBe("γ_プロジェクト"); // invalid date safely falls back to 0

    const titleAsc = sortProjectHubEntries(items, "title_asc");
    expect(titleAsc[0].title).toBe("α_プロジェクト");
    expect(titleAsc[3].title).toBe("γ_プロジェクト");

    const titleDesc = sortProjectHubEntries(items, "title_desc");
    expect(titleDesc[0].title).toBe("γ_プロジェクト");
    expect(titleDesc[3].title).toBe("α_プロジェクト");

    // ピン留め作品は並び順に関わらず先頭へ固定される
    const pinnedFirst = sortProjectHubEntries(items, "modified_desc", [items[1].canonicalPath]);
    expect(pinnedFirst[0].canonicalPath).toBe(items[1].canonicalPath);
  });

  it("ピン留め（0件表示）・タグ管理（空/重複拒否・検索対象化・他作品非破壊）・再読込復元と破損JSON復旧が動作する", () => {
    const hub = buildDemoProjectHubSnapshot();
    const pA = hub.projects[0];
    const pB = hub.projects[1];
    const storage = createMemoryStorage();

    let meta = createEmptyProjectHubMeta();

    // 負の検証: ピン留め 0 件で pinned フィルタを選ぶと 0 件を返す（全件表示しない）
    expect(filterProjectHubEntries(hub.projects, { kind: "pinned" }, "", meta)).toHaveLength(0);
    expect(countProjectsForFilter(hub.projects, { kind: "pinned" }, meta)).toBe(0);

    // ピン留め登録 → 解除
    meta = togglePinnedProjectPath(meta, pA.canonicalPath);
    expect(meta.pinnedPaths).toContain(pA.canonicalPath);
    expect(filterProjectHubEntries(hub.projects, { kind: "pinned" }, "", meta)).toHaveLength(1);
    meta = togglePinnedProjectPath(meta, pA.canonicalPath);
    expect(meta.pinnedPaths).toHaveLength(0);
    meta = togglePinnedProjectPath(meta, pB.canonicalPath);

    // 負の検証: 空文字・空白タグは拒否
    expect(addProjectHubTag(meta, pA.canonicalPath, "   ").rejectedReason).toBe("empty");

    // タグ付与 → 大文字小文字/前後空白の重複拒否
    const add1 = addProjectHubTag(meta, pA.canonicalPath, "Campaign");
    expect(add1.added).toBe(true);
    meta = add1.meta;
    expect(addProjectHubTag(meta, pA.canonicalPath, "  campaign ").rejectedReason).toBe(
      "duplicate",
    );
    meta = addProjectHubTag(meta, pB.canonicalPath, "縦型").meta;

    // タグ検索が機能する
    const tagFiltered = filterProjectHubEntries(hub.projects, { kind: "all" }, "campaign", meta);
    expect(tagFiltered).toHaveLength(1);
    expect(tagFiltered[0].canonicalPath).toBe(pA.canonicalPath);

    // 他作品のタグを破壊せず削除
    meta = removeProjectHubTag(meta, pA.canonicalPath, "CAMPAIGN");
    expect(meta.tagsByPath[pA.canonicalPath]).toBeUndefined();
    expect(meta.tagsByPath[pB.canonicalPath]).toEqual(["縦型"]);

    // 永続化と再読込復元
    meta = { ...meta, sortOrder: "title_asc" };
    saveProjectHubMeta(meta, storage);
    const reloaded = loadProjectHubMeta(storage);
    expect(reloaded.pinnedPaths).toEqual([pB.canonicalPath]);
    expect(reloaded.tagsByPath[pB.canonicalPath]).toEqual(["縦型"]);
    expect(reloaded.sortOrder).toBe("title_asc");

    // 負の検証: 破損 JSON から安全に空状態へ復旧
    storage.setItem(PROJECT_HUB_META_STORAGE_KEY, "{broken json!!");
    expect(loadProjectHubMeta(storage)).toEqual(createEmptyProjectHubMeta());
  });

  it("作品複製は元作品を変更せず連続複製でも一意名を生成し、用途別テンプレート 5 種が正しく解決される", () => {
    const hub = buildDemoProjectHubSnapshot();
    const original = hub.projects[0];
    const snapshotBefore = JSON.stringify(original);

    const dup1 = buildDuplicatedProjectEntry(original, hub.projects, {
      nowIso: "2026-12-23T01:00:00.000Z",
    });
    const dup2 = buildDuplicatedProjectEntry(original, [...hub.projects, dup1], {
      nowIso: "2026-12-23T01:01:00.000Z",
    });

    expect(JSON.stringify(original)).toBe(snapshotBefore);
    expect(dup1.title).toContain("のコピー");
    expect(dup2.title).not.toBe(dup1.title);
    expect(dup1.fileName).not.toBe(original.fileName);
    expect(dup2.fileName).not.toBe(dup1.fileName);
    expect(dup1.isLastOpened).toBe(false);

    // 制作テンプレート 5 種
    expect(PROJECT_QUICK_START_TEMPLATES).toHaveLength(5);
    expect(getProjectQuickStartTemplate("youtube_16_9")?.width).toBe(1920);
    expect(getProjectQuickStartTemplate("shorts_9_16")?.height).toBe(1920);
    expect(getProjectQuickStartTemplate("anime_24fps")?.fps).toBe(24);
    expect(getProjectQuickStartTemplate("sns_square_1_1")?.workspace).toBe("photo");
    expect(getProjectQuickStartTemplate("audio_master_48k")?.targetView).toBe("audio");

    // 負の検証: 存在しないテンプレート ID は null
    expect(getProjectQuickStartTemplate("unknown_tpl")).toBeNull();
  });

  it("プロジェクトハブとシリーズ管理画面に新 UI が描画され、暗色固定・低コントラスト白文字が 0 件である（負の検証付き）", () => {
    // 負の検証: 旧パターンを渡すと必ず検出
    expect(
      findLegacyContrastIssues(
        '<button className="bg-[var(--accent-focus)] text-white">x</button><span className="hover:bg-black/20">y</span>',
      ),
    ).toHaveLength(2);

    const hubSrc = readFileSync(
      resolve(process.cwd(), "src/features/topbar/OpenProjectModal.tsx"),
      "utf8",
    );
    const seriesSrc = readFileSync(
      resolve(process.cwd(), "src/features/project/SeriesBoardView.tsx"),
      "utf8",
    );
    expect(findLegacyContrastIssues(hubSrc)).toEqual([]);
    expect(findLegacyContrastIssues(seriesSrc)).toEqual([]);

    const hub = buildDemoProjectHubSnapshot();
    const dummyStudio = {
      projectHub: hub,
      refreshProjectHub: async () => undefined,
      openProject: async () => undefined,
      createNewProject: async () => undefined,
      switchWorkspace: async () => undefined,
    } as unknown as StudioStateController;

    const hubHtml = renderToStaticMarkup(
      createElement(OpenProjectModal, {
        open: true,
        studio: dummyStudio,
        snapshot: hub,
        onClose: () => undefined,
      }),
    );

    expect(hubHtml).toContain('data-testid="project-hub-sort-select"');
    expect(hubHtml).toContain('data-testid="project-hub-tab-pinned"');
    expect(hubHtml).toContain('data-testid="project-hub-templates-strip"');
    expect(hubHtml).toContain('data-testid="project-hub-template-youtube_16_9"');
    expect(hubHtml).toContain('data-testid="project-hub-template-shorts_9_16"');
    expect(hubHtml).toContain('data-testid="project-hub-template-anime_24fps"');
    expect(hubHtml).toContain('data-testid="project-hub-template-sns_square_1_1"');
    expect(hubHtml).toContain('data-testid="project-hub-template-audio_master_48k"');
    expect(hubHtml).toContain('data-testid="project-hub-pin-btn"');
    expect(hubHtml).toContain('data-testid="project-hub-duplicate-btn"');
    expect(hubHtml).toContain('data-testid="project-hub-tag-toggle-btn"');

    const sampleSeries: SeriesRecordDto = {
      id: "ser_demo_589",
      title: "星屑の仕立て屋",
      sharedScopeId: "scope_demo_589",
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
      episodes: [
        {
          id: "ep_demo_1",
          episodeNumber: 1,
          episodeOrder: 0,
          title: "旅立ち",
          createdAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T00:00:00.000Z",
        },
      ],
    };
    const seriesHtml = renderToStaticMarkup(
      createElement(SeriesBoardView, {
        series: sampleSeries,
        allSeries: [sampleSeries],
        projects: hub.projects.slice(0, 1),
        busy: false,
        onOpenProject: async () => undefined,
        onRenameSeries: async () => undefined,
        onAddEpisode: async () => null,
        onRenameEpisode: async () => undefined,
        onReorderEpisodes: async () => undefined,
        onCreateSeries: async () => null,
        onAssignFileProduction: async () => undefined,
      }),
    );
    expect(seriesHtml).toContain("星屑の仕立て屋");
    expect(seriesHtml).toContain("第1話");
  });
});
