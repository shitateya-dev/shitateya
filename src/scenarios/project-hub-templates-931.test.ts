import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { OpenProjectModal } from "../features/topbar/OpenProjectModal";
import {
  addProjectHubTag,
  buildDemoProjectHubSnapshot,
  createEmptyProjectHubMeta,
  PROJECT_QUICK_START_TEMPLATES,
  type ProjectHubStorageLike,
  togglePinnedProjectPath,
} from "../features/topbar/projectHubModel";
import {
  addCustomTemplate,
  createEmptyCustomTemplatesState,
  createEmptyHubHistory,
  deleteCustomTemplate,
  detectProjectHubLeak,
  exportProjectHubCsv,
  exportProjectHubJson,
  exportProjectHubMarkdown,
  importProjectHubJson,
  loadCustomTemplatesState,
  PROJECT_HUB_CUSTOM_TEMPLATES_STORAGE_KEY,
  PROJECT_HUB_HISTORY_LIMIT,
  PROJECT_HUB_SHARE_SCHEMA,
  pushHubHistory,
  redoHubHistory,
  resolveAllTemplates,
  saveCustomTemplatesState,
  toggleTemplateFavorite,
  undoHubHistory,
  updateCustomTemplate,
} from "../features/topbar/projectHubTemplatesStore";

function createMemoryStorage(): ProjectHubStorageLike & {
  setRaw(key: string, value: string): void;
} {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    setRaw: (key, value) => {
      map.set(key, value);
    },
  };
}

function buildMinimalStudio(): StudioStateController {
  return {
    clientMode: "browser",
    projectHub: buildDemoProjectHubSnapshot(),
    refreshProjectHub: async () => {},
    createNewProject: async () => {},
    switchWorkspace: async () => {},
    openProject: async () => {},
    openProjectFromHub: async () => {},
    browseProjectFromOtherLocation: async () => {},
    setDefaultProjectsDir: async () => {},
    addRegisteredProjectFolder: async () => {},
    removeRegisteredProjectFolder: async () => {},
    createProjectSeries: async () => null,
    renameProjectSeries: async () => {},
    addSeriesEpisode: async () => null,
    renameSeriesEpisode: async () => {},
    reorderSeriesEpisodes: async () => {},
    assignProjectFileProduction: async () => {},
  } as unknown as StudioStateController;
}

describe("Issue #931: プロジェクトハブ（配色統一・自作テンプレート・専用履歴・3 形式共有）", () => {
  it("S1: OpenProjectModal に固定色 emerald/sky・裸 hover:brightness・裸 hover:opacity・9px 台・disabled:opacity-<100 が残らない", () => {
    const src = readFileSync(resolve("src/features/topbar/OpenProjectModal.tsx"), "utf8");
    expect(src).not.toMatch(
      /\b(border|bg|text)-(emerald|sky|slate|zinc|gray|amber|rose|red|blue|green)-\d+/,
    );
    expect(src).not.toMatch(/(?<![a-z]:)hover:brightness-\d+/);
    expect(src).not.toMatch(/(?<![a-z]:)hover:opacity-\d+/);
    expect(src).not.toMatch(/\bdisabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/\btext-\[[0-9](?:\.[0-9]+)?px\]/);

    // テーマ CSS 変数を使用していることを確認
    expect(src).toContain("var(--tone-emerald-bg)");
    expect(src).toContain("var(--tone-cyan-bg)");
    expect(src).toContain("enabled:hover:brightness-110");

    // SSR レンダリングで新 UI が描画され、既定 5 種に削除ボタンが出ないこと
    const html = renderToStaticMarkup(
      createElement(OpenProjectModal, {
        open: true,
        studio: buildMinimalStudio(),
        onClose: () => {},
      }),
    );
    expect(html).toContain('data-testid="project-hub-undo-btn"');
    expect(html).toContain('data-testid="project-hub-redo-btn"');
    expect(html).toContain('data-testid="project-hub-share-toggle-btn"');
    expect(html).toContain('data-testid="project-hub-custom-template-toggle-btn"');
    expect(html).toContain('data-testid="project-hub-template-search"');
    for (const tpl of PROJECT_QUICK_START_TEMPLATES) {
      expect(html).toContain(`data-testid="project-hub-template-${tpl.id}"`);
      expect(html).toContain(`data-testid="project-hub-template-fav-${tpl.id}"`);
      expect(html).not.toContain(`data-testid="project-hub-template-delete-${tpl.id}"`);
      expect(html).not.toContain(`data-testid="project-hub-template-edit-${tpl.id}"`);
    }
  });

  it("S2: 自作テンプレート保存・編集・★先頭固定・検索・削除・永続化・破損復旧・既定 5 種保護と不正入力拒否", () => {
    const storage = createMemoryStorage();
    let state = createEmptyCustomTemplatesState();

    // 負の検証: 空名・範囲外解像度/FPS・非数値・既定削除を拒否
    expect(
      addCustomTemplate(state, {
        label: "   \u0007 ",
        memo: "x",
        width: 1920,
        height: 1080,
        fps: 30,
        purpose: "video",
      }).reason,
    ).toBe("empty_label");
    expect(
      addCustomTemplate(state, {
        label: "異常解像度",
        memo: "",
        width: 8,
        height: 1080,
        fps: 30,
        purpose: "video",
      }).reason,
    ).toBe("invalid_dimensions");
    expect(
      addCustomTemplate(state, {
        label: "異常FPS",
        memo: "",
        width: 1920,
        height: 1080,
        fps: 999,
        purpose: "video",
      }).reason,
    ).toBe("invalid_fps");
    expect(
      addCustomTemplate(state, {
        label: "YouTube 横型",
        memo: "既定と同名",
        width: 1920,
        height: 1080,
        fps: 30,
        purpose: "video",
      }).reason,
    ).toBe("duplicate_label");
    expect(deleteCustomTemplate(state, "youtube_16_9").reason).toBe("builtin_protected");
    expect(
      updateCustomTemplate(state, "youtube_16_9", {
        label: "改変",
        memo: "",
        width: 1280,
        height: 720,
        fps: 24,
        purpose: "video",
      }).reason,
    ).toBe("builtin_protected");

    // 正常保存（制御文字は除去）
    const added = addCustomTemplate(
      state,
      {
        label: "社内解説\u0000 4K",
        memo: "週次定例用\t高画質",
        width: 3840,
        height: 2160,
        fps: 60,
        purpose: "video",
        favorite: false,
      },
      { nowIso: "2026-12-23T08:00:00.000Z" },
    );
    expect(added.ok).toBe(true);
    expect(added.template?.label).toBe("社内解説 4K");
    state = added.state;
    const customId = added.template?.id ?? "";

    // 重複名拒否（大文字小文字・前後空白）
    expect(
      addCustomTemplate(state, {
        label: "  社内解説 4K ",
        memo: "",
        width: 1920,
        height: 1080,
        fps: 30,
        purpose: "video",
      }).reason,
    ).toBe("duplicate_label");

    // ★お気に入り登録で既定・自作を問わず先頭固定
    state = toggleTemplateFavorite(state, customId);
    let list = resolveAllTemplates(state);
    expect(list[0].id).toBe(customId);
    expect(list[0].favorite).toBe(true);

    // 既定も★固定でき、削除不可のまま先頭群に入る
    state = toggleTemplateFavorite(state, "anime_24fps");
    list = resolveAllTemplates(state);
    expect(list.slice(0, 2).map((t) => t.id)).toContain("anime_24fps");
    expect(list.slice(0, 2).map((t) => t.id)).toContain(customId);

    // 検索（メモ・用途・仕様）
    expect(resolveAllTemplates(state, "週次定例").map((t) => t.id)).toEqual([customId]);
    expect(resolveAllTemplates(state, "存在しない語句")).toHaveLength(0);

    // 編集・永続化・再読込復元
    const edited = updateCustomTemplate(state, customId, {
      label: "社内解説 4K 改",
      memo: "音声重視",
      width: 3840,
      height: 2160,
      fps: 30,
      purpose: "audio",
    });
    expect(edited.ok).toBe(true);
    saveCustomTemplatesState(edited.state, storage);
    const reloaded = loadCustomTemplatesState(storage);
    expect(reloaded.customTemplates[0].label).toBe("社内解説 4K 改");
    expect(reloaded.favoriteBuiltInIds).toEqual(["anime_24fps"]);

    // 削除（自作のみ削除可）
    const deleted = deleteCustomTemplate(reloaded, customId);
    expect(deleted.ok).toBe(true);
    expect(deleted.state.customTemplates).toHaveLength(0);

    // 負の検証: 破損 JSON から安全に空状態へ復旧
    storage.setRaw(PROJECT_HUB_CUSTOM_TEMPLATES_STORAGE_KEY, "{broken json!!!");
    expect(loadCustomTemplatesState(storage)).toEqual(createEmptyCustomTemplatesState());
  });

  it("S3: 専用 Undo/Redo が最大 50 段でピン・タグ・テンプレート・シリーズ所属変更を往復できる", () => {
    const hub = buildDemoProjectHubSnapshot();
    const targetProject = hub.projects[0];
    const baseMeta = createEmptyProjectHubMeta();
    const baseTemplates = createEmptyCustomTemplatesState();
    let stack = createEmptyHubHistory();

    // 空のとき Undo/Redo は no-op
    expect(
      undoHubHistory(stack, { hubMeta: baseMeta, templatesState: baseTemplates }).snapshot,
    ).toBeNull();
    expect(
      redoHubHistory(stack, { hubMeta: baseMeta, templatesState: baseTemplates }).snapshot,
    ).toBeNull();

    // ピン留め → シリーズ所属変更 → 自作テンプレート追加
    const pinnedMeta = togglePinnedProjectPath(baseMeta, targetProject.canonicalPath);
    stack = pushHubHistory(stack, { hubMeta: baseMeta, templatesState: baseTemplates });

    const beforeAssign = {
      path: targetProject.path,
      seriesId: null,
      episodeId: null,
      deliverableKind: "standalone" as const,
      shareSeriesSettings: false,
    };
    const afterAssign = {
      path: targetProject.path,
      seriesId: "series_demo",
      episodeId: "ep_1",
      deliverableKind: "main" as const,
      shareSeriesSettings: true,
    };
    stack = pushHubHistory(stack, {
      hubMeta: pinnedMeta,
      templatesState: baseTemplates,
      seriesAssignment: { before: beforeAssign, after: afterAssign },
    });

    const taggedMeta = addProjectHubTag(pinnedMeta, targetProject.canonicalPath, "優先").meta;
    const addedTpl = addCustomTemplate(baseTemplates, {
      label: "定例縦型",
      memo: "テスト",
      width: 1080,
      height: 1920,
      fps: 30,
      purpose: "video",
    }).state;
    stack = pushHubHistory(stack, { hubMeta: taggedMeta, templatesState: baseTemplates });

    // Undo 1: 自作テンプレート追加を取り消す
    const u1 = undoHubHistory(stack, { hubMeta: taggedMeta, templatesState: addedTpl });
    expect(u1.snapshot?.templatesState.customTemplates).toHaveLength(0);
    stack = u1.stack;

    // Undo 2: シリーズ所属変更を取り消す
    const u2 = undoHubHistory(stack, { hubMeta: taggedMeta, templatesState: baseTemplates });
    expect(u2.assignmentToApply).toEqual(beforeAssign);
    stack = u2.stack;

    // Redo 2: シリーズ所属変更をやり直す
    const r2 = redoHubHistory(stack, { hubMeta: pinnedMeta, templatesState: baseTemplates });
    expect(r2.assignmentToApply).toEqual(afterAssign);
    stack = r2.stack;

    // 50 段上限確認
    let cappedStack = createEmptyHubHistory();
    for (let i = 0; i < PROJECT_HUB_HISTORY_LIMIT + 15; i += 1) {
      cappedStack = pushHubHistory(cappedStack, {
        hubMeta: { ...baseMeta, sortOrder: i % 2 === 0 ? "title_asc" : "title_desc" },
        templatesState: baseTemplates,
      });
    }
    expect(cappedStack.past).toHaveLength(PROJECT_HUB_HISTORY_LIMIT);
  });

  it("S4: 3 形式書き出し（MD/CSV BOM＋数式防御/JSON）と重複 3 方針・破損防御・漏洩ゼロ", () => {
    const hub = buildDemoProjectHubSnapshot();
    const evilProject = {
      ...hub.projects[0],
      title: '=HYPERLINK("http://evil","Click")',
      sourceFolderLabel: "/Users/secret/client-a",
    };
    const meta = addProjectHubTag(
      togglePinnedProjectPath(createEmptyProjectHubMeta(), evilProject.canonicalPath),
      evilProject.canonicalPath,
      "+SUM(1,2)",
    ).meta;
    const baseState = addCustomTemplate(
      createEmptyCustomTemplatesState(),
      {
        label: "定番リール",
        memo: "@CMD('calc')",
        width: 1080,
        height: 1920,
        fps: 30,
        purpose: "video",
        favorite: true,
      },
      { nowIso: "2026-12-23T08:00:00.000Z" },
    ).state;

    // 1. Markdown
    const md = exportProjectHubMarkdown([evilProject], meta, baseState);
    expect(md).toContain("# プロジェクト一覧・テンプレート台帳");
    expect(md).toContain("定番リール");
    expect(detectProjectHubLeak(md)).toEqual([]);

    // 2. CSV (UTF-8 BOM + 数式無害化)
    const csv = exportProjectHubCsv([evilProject], meta, baseState);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+SUM(1,2)");
    expect(csv).toContain("'@CMD('calc')");
    expect(detectProjectHubLeak(csv)).toEqual([]);

    // 3. JSON (ID・絶対パス非露出)
    const json = exportProjectHubJson([evilProject], meta, baseState, {
      nowIso: "2026-12-23T08:00:00.000Z",
    });
    expect(detectProjectHubLeak(json)).toEqual([]);
    const parsed = JSON.parse(json) as { schema: string; templates: { id?: string }[] };
    expect(parsed.schema).toBe(PROJECT_HUB_SHARE_SCHEMA);
    expect(parsed.templates[0].id).toBeUndefined();

    // 4. 破損 JSON / スキーマ違いの負の検証
    expect(importProjectHubJson(baseState, "{broken", "skip").ok).toBe(false);
    expect(importProjectHubJson(baseState, '{"templates":[]}', "skip").ok).toBe(false);
    expect(importProjectHubJson(baseState, "   ", "skip").ok).toBe(false);

    // 5. 重複 3 方針 + 既定 5 種保護 + 制御文字/範囲外補正
    const incoming = JSON.stringify({
      schema: PROJECT_HUB_SHARE_SCHEMA,
      version: 1,
      templates: [
        {
          label: "定番リール",
          memo: "上書き版\u0007",
          width: 99999,
          height: 1080,
          fps: 0,
          purpose: "photo",
          favorite: false,
        },
        {
          label: "YouTube 横型",
          memo: "既定乗っ取り試行",
          width: 1280,
          height: 720,
          fps: 24,
          purpose: "video",
        },
        {
          label: "新規ショート",
          memo: "追加テスト",
          width: 1080,
          height: 1920,
          fps: 60,
          purpose: "video",
        },
      ],
    });

    const skipRes = importProjectHubJson(baseState, incoming, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.addedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.protectedBuiltInCount).toBe(1);

    const overwriteRes = importProjectHubJson(baseState, incoming, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1);
    expect(overwriteRes.protectedBuiltInCount).toBe(1);
    expect(overwriteRes.sanitizedCount).toBeGreaterThanOrEqual(2);
    const updatedReel = overwriteRes.state.customTemplates.find((t) => t.label === "定番リール");
    expect(updatedReel?.width).toBe(16384);
    expect(updatedReel?.fps).toBe(1);
    expect(updatedReel?.memo).toBe("上書き版");

    const renameRes = importProjectHubJson(baseState, incoming, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.addedCount).toBe(1);
    expect(renameRes.state.customTemplates.some((t) => t.label === "定番リール (2)")).toBe(true);
    expect(renameRes.state.customTemplates.some((t) => t.label === "YouTube 横型 (2)")).toBe(true);
  });
});
