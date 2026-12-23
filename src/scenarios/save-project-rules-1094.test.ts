import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { SaveProjectModal } from "../features/topbar/SaveProjectModal";
import {
  applyNamingRuleToFileName,
  BUILT_IN_SAVE_PROJECT_RULES,
  buildSaveProjectDraftSnapshot,
  computeSaveProjectRuleDiff,
  createSaveProjectCustomRule,
  createSaveProjectRuleHistory,
  escapeCsvFormulaCell,
  filterSaveProjectRules,
  formatSaveProjectRulePackJson,
  formatSaveProjectRulesCsv,
  formatSaveProjectRulesMarkdown,
  importSaveProjectRulePackJson,
  loadSaveProjectCustomRules,
  pushSaveProjectRuleHistory,
  redoSaveProjectRuleHistory,
  removeSaveProjectCustomRule,
  SAVE_PROJECT_RULE_HISTORY_MAX,
  SAVE_PROJECT_RULE_PACK_SCHEMA,
  SAVE_PROJECT_RULES_STORAGE_KEY,
  saveSaveProjectCustomRules,
  toggleSaveProjectRuleFavorite,
  undoSaveProjectRuleHistory,
} from "../features/topbar/saveProjectRuleStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function buildMockStudio(project: ProjectSnapshotDto_Serialize): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.14",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
    density: "laptop",
    viewportWidth: 1366,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project.id,
      lastRevision: project.revision,
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: false,
    setExportModalOpen: noop,
    lastExportSummary: null,
    activeTool: "select",
    setActiveTool: noop,
    zoom: 1,
    setZoom: noop,
    fitMode: true,
    setFitMode: noop,
    zoomIn: noop,
    zoomOut: noop,
    zoomFit: noop,
    zoomActual: noop,
    showSafeGuides: false,
    setShowSafeGuides: noop,
    showRulers: true,
    setShowRulers: noop,
    compareBefore: false,
    setCompareBefore: noop,
    docksHidden: false,
    setDocksHidden: noop,
    selectedLayerId: null,
    setSelectedLayerId: noop,
    histogram: null,
    setHistogram: noop,
    cursorInfo: null,
    setCursorInfo: noop,
    loadedImages: new Map(),
    timelineTool: "select",
    setTimelineTool: noop,
    snapEnabled: true,
    setSnapEnabled: noop,
    playheadMs: 0,
    setPlayheadMs: noop,
    isPlaying: false,
    setIsPlaying: noop,
    togglePlayback: noop,
    stepFrames: noop,
    loopPlayback: true,
    setLoopPlayback: noop,
    timelineZoom: 1,
    setTimelineZoom: noop,
    monitorAspectId: "landscape_16_9",
    setMonitorAspectId: noop,
    previewScale: "half",
    setPreviewScale: noop,
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: [],
    mediaPool: [],
    mediaThumbUrls: new Map(),
    compactDrawer: "inspector",
    setCompactDrawer: noop,
    createNewProject: asyncNoop,
    openProject: asyncNoop,
    openExistingProject: asyncNoop,
    saveProject: asyncNoop,
    saveProjectAs: asyncNoop,
    saveCurrentProject: asyncNoop,
    switchWorkspace: asyncNoop,
    addMediaAssetsViaDialog: asyncNoop,
    addMediaAssetsFromPaths: asyncNoop,
    addMediaAssetsFromFiles: asyncNoop,
    removeMediaAsset: asyncNoop,
    addImageFromFile: asyncNoop,
    addImageViaDialog: asyncNoop,
    addLayerOfKind: asyncNoop,
    importPsdViaDialog: asyncNoop,
    importPsdFromFile: asyncNoop,
    updateLayer: asyncNoop,
    moveLayerOrder: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    applyCrop: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    exportPhotoImage: async () => null,
    addMediaItemToTimeline: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    addTrack: asyncNoop,
    toggleTrackMute: noop,
    toggleTrackSolo: noop,
    toggleTrackVisible: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitTimelineClip: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeTimelineClip: asyncNoop,
    removeSelectedTimelineClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertDuckingRule: asyncNoop,
    setAudioMixPreset: asyncNoop,
    upsertSubtitleCue: asyncNoop,
    removeSubtitleCue: asyncNoop,
    importSubtitlesSrt: asyncNoop,
    exportSubtitlesSrt: async () => null,
    exportTimelineVideo: async () => null,
  };
}

describe("Issue #1094: 作品保存モーダル 案件別命名規則・履歴・A/B比較・3形式共有シナリオ", () => {
  it("シナリオ 1: 既存ガード・ホバーテーマ連動・トークン統一を維持し、閉状態で「重複時の扱い:」を露出しない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "SaveRule_1094",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const studio = buildMockStudio(project);
    const html = renderToStaticMarkup(
      createElement(SaveProjectModal, { open: true, studio, onClose: () => {} }),
    );

    expect(html).toContain('data-testid="save-project-modal"');
    expect(html).toContain('data-testid="save-project-rules-toolbar"');
    expect(html).toContain("履歴 1/50");
    expect(html).toContain("案A記録");
    expect(html).toContain("案B記録");
    expect(html).toContain("独自ルール (0)");
    expect(html).toContain("共有");
    expect(html).toContain("既定の保存先に保存");
    expect(html).not.toContain("重複時の扱い:");

    const modalSrc = readRepoFile("src/features/topbar/SaveProjectModal.tsx");
    const themeCss = readRepoFile("src/styles/theme.css");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);
    const usedVars = modalSrc.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
    const undefinedVars = usedVars
      .map((m) => m.slice(4, -1))
      .filter((name) => !definedVars.has(name));
    expect(undefinedVars).toEqual([]);
    expect(modalSrc).not.toContain("text-[var(--text-muted)]");
    expect(modalSrc).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(modalSrc).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect(modalSrc).toContain("enabled:hover:brightness-110");
    expect(modalSrc).not.toContain("text-white");
    expect(modalSrc).toContain("busyRef");
    expect(modalSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
  });

  it("シナリオ 2: 独自保存ルール管理（保存・危険文字防御・検索・★先頭固定・既定保護・破損復旧）", () => {
    const storage = createMemoryStorage();

    // 既定ルール同名・危険文字は拒否
    expect(
      createSaveProjectCustomRule(
        {
          label: "標準保存",
          prefix: "STD",
          separator: "_",
          includeDate: false,
          includeVersion: false,
          versionNumber: 1,
          assignmentMode: "standalone",
          deliverableKind: "standalone",
          shareSeriesSettings: false,
        },
        [],
      ).ok,
    ).toBe(false);

    expect(
      createSaveProjectCustomRule(
        {
          label: "危険接頭辞",
          prefix: "../evil/path",
          separator: "_",
          includeDate: false,
          includeVersion: false,
          versionNumber: 1,
          assignmentMode: "standalone",
          deliverableKind: "standalone",
          shareSeriesSettings: false,
        },
        [],
      ).ok,
    ).toBe(false);

    // 正常登録＋ホーム経路/制御文字サニタイズ
    const r1 = createSaveProjectCustomRule(
      {
        label: "顧客\u0000提出版",
        memo: "保存参照 /Users/alice/work/note.txt 用",
        prefix: "CLNT",
        separator: "_",
        includeDate: true,
        includeVersion: true,
        versionNumber: 2,
        assignmentMode: "standalone",
        deliverableKind: "standalone",
        shareSeriesSettings: false,
      },
      [],
      1000,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.rule.label).toBe("顧客提出版");
    expect(r1.rule.memo).not.toContain("/Users/alice");
    expect(r1.rule.memo).toContain("[path]");

    const r2 = createSaveProjectCustomRule(
      {
        label: "定例シリーズ回",
        memo: "毎週火曜更新",
        prefix: "EP",
        separator: "-",
        includeDate: false,
        includeVersion: true,
        versionNumber: 3,
        assignmentMode: "series",
        deliverableKind: "main",
        shareSeriesSettings: true,
      },
      r1.nextCustomRules,
      2000,
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    // ファイル名生成確認
    const generated = applyNamingRuleToFileName("特番", r1.rule, new Date(2026, 11, 23));
    expect(generated).toBe("CLNT_特番_20261223_v02.sht");

    // 検索・★先頭固定・永続化
    expect(
      filterSaveProjectRules([...BUILT_IN_SAVE_PROJECT_RULES, ...r2.nextCustomRules], "CLNT").map(
        (r) => r.label,
      ),
    ).toEqual(["顧客提出版"]);
    const starred = toggleSaveProjectRuleFavorite(r2.nextCustomRules, r2.rule.id);
    expect(starred[0].label).toBe("定例シリーズ回");
    saveSaveProjectCustomRules(starred, storage);
    const reloaded = loadSaveProjectCustomRules(storage);
    expect(reloaded.storageCorrupt).toBe(false);
    expect(reloaded.recoveredCorruptCount).toBe(0);
    expect(reloaded.rules.map((r) => r.label)).toEqual(["定例シリーズ回", "顧客提出版"]);

    // 破損データ復旧
    storage.setItem(
      SAVE_PROJECT_RULES_STORAGE_KEY,
      JSON.stringify([
        { id: "ok_1", label: "正常復旧", prefix: "OK", separator: "_" },
        { id: "bad_sep", label: "不正区切り", prefix: "X", separator: "/" },
        { id: "bad_pfx", label: "危険接頭辞", prefix: "../bad", separator: "_" },
        { id: "builtin_standard", label: "既定ID衝突", prefix: "STD", separator: "_" },
      ]),
    );
    const recovered = loadSaveProjectCustomRules(storage);
    expect(recovered.recoveredCorruptCount).toBe(3);
    expect(recovered.rules.map((r) => r.label)).toEqual(["正常復旧"]);

    storage.setItem(SAVE_PROJECT_RULES_STORAGE_KEY, "{broken");
    expect(loadSaveProjectCustomRules(storage).storageCorrupt).toBe(true);

    // 既定削除保護・独自削除許可
    expect(removeSaveProjectCustomRule(starred, "builtin_standard")).toHaveLength(2);
    expect(removeSaveProjectCustomRule(starred, r1.rule.id)).toHaveLength(1);
  });

  it("シナリオ 3: Undo/Redo 最大 50 手・重複抑止・A/B 7項目差分比較", () => {
    const base = buildSaveProjectDraftSnapshot("a.sht", {
      prefix: "",
      separator: "_",
      includeDate: false,
      includeVersion: false,
      versionNumber: 1,
      assignmentMode: "standalone",
      deliverableKind: "standalone",
      shareSeriesSettings: false,
    });
    let history = createSaveProjectRuleHistory(base);
    history = pushSaveProjectRuleHistory(history, { ...base });
    expect(history.entries).toHaveLength(1);

    for (let i = 1; i <= 55; i += 1) {
      history = pushSaveProjectRuleHistory(history, {
        ...base,
        fileName: `ep_${i}.sht`,
        versionNumber: i,
      });
    }
    expect(history.entries).toHaveLength(SAVE_PROJECT_RULE_HISTORY_MAX);
    expect(history.entries[history.index].fileName).toBe("ep_55.sht");
    history = undoSaveProjectRuleHistory(history);
    expect(history.entries[history.index].fileName).toBe("ep_54.sht");
    history = redoSaveProjectRuleHistory(history);
    expect(history.entries[history.index].fileName).toBe("ep_55.sht");

    const alt = {
      fileName: "b.sht",
      prefix: "DLV",
      separator: "-" as const,
      includeDate: true,
      includeVersion: true,
      versionNumber: 2,
      assignmentMode: "series" as const,
      deliverableKind: "main" as const,
      shareSeriesSettings: true,
    };
    const diff = computeSaveProjectRuleDiff(base, alt);
    expect(diff.count).toBe(7);
    expect(computeSaveProjectRuleDiff(base, base).count).toBe(0);
  });

  it("シナリオ 4: MD/CSV(BOM+数式防御)/JSON(0件ガード・非露出) と安全 JSON 取り込み 3 方針", () => {
    const snap = buildSaveProjectDraftSnapshot("main.sht", {
      prefix: "PRJ",
      separator: "_",
      includeDate: true,
      includeVersion: false,
      versionNumber: 1,
      assignmentMode: "standalone",
      deliverableKind: "standalone",
      shareSeriesSettings: false,
    });

    expect(formatSaveProjectRulePackJson([]).ok).toBe(false);

    const created = createSaveProjectCustomRule(
      {
        label: "=SUM(1,1)ルール",
        memo: "参照 /home/user/secret.txt",
        prefix: "PRJ",
        separator: "_",
        includeDate: true,
        includeVersion: true,
        versionNumber: 1,
        assignmentMode: "standalone",
        deliverableKind: "standalone",
        shareSeriesSettings: false,
        favorite: true,
      },
      [],
      5000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const md = formatSaveProjectRulesMarkdown(snap, created.nextCustomRules);
    expect(md).toContain("# 作品ファイル命名・保存ルール仕様書");
    expect(md).toContain("★");
    expect(md).not.toContain(created.rule.id);
    expect(md).not.toContain("/home/user/secret.txt");

    const csv = formatSaveProjectRulesCsv(snap, created.nextCustomRules);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,1)ルール"');
    expect(escapeCsvFormulaCell("@mail")).toBe('"\'@mail"');
    expect(csv).not.toContain(created.rule.id);
    expect(csv).not.toContain("/home/user/secret.txt");

    const exported = formatSaveProjectRulePackJson(
      created.nextCustomRules,
      "2026-12-23T12:00:00.000Z",
    );
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(SAVE_PROJECT_RULE_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id":');
    expect(exported.json).not.toContain("/home/user/secret.txt");

    expect(importSaveProjectRulePackJson("{bad", created.nextCustomRules, "skip").ok).toBe(false);
    const incoming = JSON.stringify({
      schema: SAVE_PROJECT_RULE_PACK_SCHEMA,
      version: 1,
      rules: [
        { label: "=SUM(1,1)ルール", prefix: "NEW", separator: "-", memo: "更新 /Users/bob/x.sht" },
        { label: "標準保存", prefix: "STD", separator: "_" },
        { label: "危険NG", prefix: "..\\hack", separator: "_" },
        { label: "区切りNG", prefix: "OK", separator: "/" },
        { label: "新規ルール", prefix: "ADD", separator: "_", memo: "新\u0000規" },
      ],
    });

    const skipRes = importSaveProjectRulePackJson(incoming, created.nextCustomRules, "skip", 6000);
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 2,
    });
    expect(skipRes.nextCustomRules.find((r) => r.label === "新規ルール")?.memo).toBe("新規");

    const overwriteRes = importSaveProjectRulePackJson(
      incoming,
      created.nextCustomRules,
      "overwrite",
      6000,
    );
    expect(overwriteRes.summary).toEqual({
      added: 1,
      overwritten: 1,
      renamed: 0,
      skipped: 1,
      rejected: 2,
    });
    expect(overwriteRes.nextCustomRules.find((r) => r.label === "=SUM(1,1)ルール")?.prefix).toBe(
      "NEW",
    );

    const renameRes = importSaveProjectRulePackJson(
      incoming,
      created.nextCustomRules,
      "rename",
      6000,
    );
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 2,
    });
    expect(renameRes.nextCustomRules.some((r) => r.label === "標準保存 (2)")).toBe(true);
    expect(renameRes.nextCustomRules.some((r) => r.label === "=SUM(1,1)ルール (2)")).toBe(true);
  });
});
