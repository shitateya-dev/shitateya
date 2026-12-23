import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { AlignDistributePopover } from "../features/photo/AlignDistributePopover";
import {
  buildGuideLayoutSnapshot,
  computeGuideLayoutDiff,
  createGuideLayoutHistory,
  createGuideLayoutPreset,
  escapeCsvFormulaCell,
  filterGuideLayoutPresets,
  formatGuideLayoutPackJson,
  formatGuideLayoutPlanCsv,
  formatGuideLayoutPlanMarkdown,
  GUIDE_LAYOUT_HISTORY_MAX,
  GUIDE_LAYOUT_PACK_SCHEMA,
  GUIDE_LAYOUT_PRESETS_STORAGE_KEY,
  importGuideLayoutPackJson,
  loadGuideLayoutPresets,
  pushGuideLayoutHistory,
  redoGuideLayoutHistory,
  removeGuideLayoutPreset,
  saveGuideLayoutPresets,
  toggleGuideLayoutFavorite,
  undoGuideLayoutHistory,
} from "../features/photo/guideLayoutPresetStore";
import { photoGuidesStoreActions } from "../features/photo/guidesAlignmentEngine";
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
    selectedLayerId: project.layers[0]?.id ?? null,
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

afterEach(() => {
  photoGuidesStoreActions.resetAll({ clearStorage: true });
});

describe("Issue #1083: 整列・ガイドポップオーバー 独自構成管理・履歴・A/B比較・3形式共有シナリオ", () => {
  it("シナリオ 1: 既存機能・ガード・トークン統一を維持し、閉状態で「重複時の扱い:」を露出しない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Align_Preset_1083",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const studio = buildMockStudio(project);

    const html = renderToStaticMarkup(
      createElement(AlignDistributePopover, {
        studio,
        project,
        selectedLayer: null,
        initialOpen: true,
      }),
    );

    expect(html).toContain('data-testid="photo-guides-align-popover"');
    expect(html).toContain("z-20");
    expect(html).toContain("overflow-y-auto");
    expect(html).toContain('data-testid="guide-layout-ops-toolbar"');
    expect(html).toContain("履歴 1/50");
    expect(html).toContain("案A記録");
    expect(html).toContain("案B記録");
    expect(html).toContain("独自構成 (0)");
    expect(html).toContain("共有");
    expect(html).not.toContain("重複時の扱い:");

    const popoverSrc = readRepoFile("src/features/photo/AlignDistributePopover.tsx");
    const themeCss = readRepoFile("src/styles/theme.css");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);
    const usedVars = popoverSrc.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
    const undefinedVars = usedVars
      .map((m) => m.slice(4, -1))
      .filter((name) => !definedVars.has(name));
    expect(undefinedVars).toEqual([]);
    expect(popoverSrc).not.toContain("text-[var(--text-muted)]");
    expect(popoverSrc).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(popoverSrc).not.toContain("hover:brightness-");
    expect(popoverSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(popoverSrc).toContain(
      "event.isComposing || event.keyCode === 229 || event.defaultPrevented",
    );
    expect(popoverSrc).toContain('document.querySelector(\'[role="dialog"][aria-modal="true"]\')');
  });

  it("シナリオ 2: 独自ガイド構成の保存・検索・★先頭固定・永続化・破損復旧・既定3種保護", () => {
    const storage = createMemoryStorage();

    // 既定3種と同名は拒否
    const builtInDup = createGuideLayoutPreset(
      {
        label: "中央クロス",
        guides: [{ axis: "vertical", positionRatio: 0.5 }],
        visible: true,
        snapEnabled: true,
      },
      [],
      1000,
    );
    expect(builtInDup.ok).toBe(false);

    // 制御文字・絶対ローカルパスを無害化して保存
    const r1 = createGuideLayoutPreset(
      {
        label: "SNS\u0000縦サムネ",
        memo: "参照 /Users/alice/Pictures/ref.png 用",
        guides: [
          { axis: "vertical", positionRatio: 0.25 },
          { axis: "horizontal", positionRatio: 0.75 },
        ],
        visible: true,
        snapEnabled: true,
      },
      [],
      1000,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.preset.label).toBe("SNS縦サムネ");
    expect(r1.preset.memo).not.toContain("/Users/alice");
    expect(r1.preset.memo).toContain("[path]");

    const r2 = createGuideLayoutPreset(
      {
        label: "LP余白基準",
        memo: "左右10%余白",
        guides: [
          { axis: "vertical", positionRatio: 0.1 },
          { axis: "vertical", positionRatio: 0.9 },
          { axis: "horizontal", positionRatio: 0.5 },
        ],
        visible: false,
        snapEnabled: false,
      },
      r1.nextPresets,
      2000,
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    // 検索（名前・メモ・本数・軸）
    expect(filterGuideLayoutPresets(r2.nextPresets, "LP").map((p) => p.label)).toEqual([
      "LP余白基準",
    ]);
    expect(filterGuideLayoutPresets(r2.nextPresets, "3本").map((p) => p.label)).toEqual([
      "LP余白基準",
    ]);
    expect(filterGuideLayoutPresets(r2.nextPresets, "横").length).toBe(2);

    // ★お気に入り先頭固定
    const starred = toggleGuideLayoutFavorite(r2.nextPresets, r2.preset.id);
    expect(starred[0].label).toBe("LP余白基準");
    expect(starred[0].favorite).toBe(true);

    // 永続化と再読込
    saveGuideLayoutPresets(starred, storage);
    const reloaded = loadGuideLayoutPresets(storage);
    expect(reloaded.storageCorrupt).toBe(false);
    expect(reloaded.recoveredCorruptCount).toBe(0);
    expect(reloaded.presets.map((p) => p.label)).toEqual(["LP余白基準", "SNS縦サムネ"]);

    // 破損データ・範囲外位置・不正軸の復旧
    storage.setItem(
      GUIDE_LAYOUT_PRESETS_STORAGE_KEY,
      JSON.stringify([
        {
          id: "ok_1",
          label: "復旧正常",
          memo: "有効",
          guides: [{ axis: "vertical", positionRatio: 0.5 }],
          visible: true,
          snapEnabled: true,
        },
        {
          id: "bad_ratio",
          label: "範囲外",
          guides: [{ axis: "vertical", positionRatio: 1.5 }],
        },
        {
          id: "bad_axis",
          label: "不正軸",
          guides: [{ axis: "diagonal", positionRatio: 0.5 }],
        },
        {
          id: "center_cross",
          label: "既定ID衝突",
          guides: [],
        },
      ]),
    );
    const recovered = loadGuideLayoutPresets(storage);
    expect(recovered.storageCorrupt).toBe(false);
    expect(recovered.recoveredCorruptCount).toBe(3);
    expect(recovered.presets.map((p) => p.label)).toEqual(["復旧正常"]);

    // 完全破損JSON
    storage.setItem(GUIDE_LAYOUT_PRESETS_STORAGE_KEY, "{broken");
    const broken = loadGuideLayoutPresets(storage);
    expect(broken.storageCorrupt).toBe(true);
    expect(broken.presets).toEqual([]);

    // 既定IDの削除防御・独自削除許可
    expect(removeGuideLayoutPreset(starred, "rule_of_thirds")).toHaveLength(2);
    expect(removeGuideLayoutPreset(starred, r1.preset.id)).toHaveLength(1);
  });

  it("シナリオ 3: Undo/Redo 最大 50 手・重複抑止・A/B 5項目差分比較", () => {
    const initial = buildGuideLayoutSnapshot([], true, true);
    let history = createGuideLayoutHistory(initial);

    // 同一構成は水増ししない
    history = pushGuideLayoutHistory(history, buildGuideLayoutSnapshot([], true, true));
    expect(history.entries).toHaveLength(1);

    // 55 ステップ投入して上限 50 手に収まることを確認
    for (let i = 1; i <= 55; i += 1) {
      const ratio = Math.round((i / 100) * 1000) / 1000;
      history = pushGuideLayoutHistory(history, {
        guides: [{ axis: "vertical", positionRatio: ratio }],
        visible: i % 2 === 0,
        snapEnabled: true,
      });
    }
    expect(history.entries).toHaveLength(GUIDE_LAYOUT_HISTORY_MAX);
    expect(history.index).toBe(GUIDE_LAYOUT_HISTORY_MAX - 1);
    expect(history.entries[history.index].guides[0].positionRatio).toBe(0.55);

    history = undoGuideLayoutHistory(history);
    expect(history.entries[history.index].guides[0].positionRatio).toBe(0.54);
    expect(history.entries[history.index].visible).toBe(true);

    history = redoGuideLayoutHistory(history);
    expect(history.entries[history.index].guides[0].positionRatio).toBe(0.55);

    // 5項目差分
    const snapA = {
      guides: [{ axis: "vertical" as const, positionRatio: 0.25 }],
      visible: true,
      snapEnabled: true,
    };
    const snapB = {
      guides: [
        { axis: "vertical" as const, positionRatio: 0.3 },
        { axis: "vertical" as const, positionRatio: 0.7 },
        { axis: "horizontal" as const, positionRatio: 0.5 },
      ],
      visible: false,
      snapEnabled: false,
    };
    const diff = computeGuideLayoutDiff(snapA, snapB);
    expect(diff.count).toBe(5);
    expect(diff.fields).toEqual([
      "verticalCount",
      "horizontalCount",
      "positions",
      "visible",
      "snapEnabled",
    ]);
    expect(computeGuideLayoutDiff(snapA, snapA).count).toBe(0);
  });

  it("シナリオ 4: MD/CSV(BOM+数式防御)/JSON(0件ガード・非露出) と安全 JSON 取り込み 3 方針", () => {
    const snap = {
      guides: [{ axis: "vertical" as const, positionRatio: 0.5 }],
      visible: true,
      snapEnabled: true,
    };

    // 0件 JSON ガード
    const emptyJson = formatGuideLayoutPackJson([]);
    expect(emptyJson.ok).toBe(false);

    const created = createGuideLayoutPreset(
      {
        label: "=SUM(1,1)確認用",
        memo: "参照 /home/user/secret.png",
        guides: [{ axis: "horizontal", positionRatio: 0.333 }],
        visible: true,
        snapEnabled: false,
        favorite: true,
      },
      [],
      5000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Markdown
    const md = formatGuideLayoutPlanMarkdown(snap, created.nextPresets);
    expect(md).toContain("# レイアウトガイド仕様表");
    expect(md).toContain("★");
    expect(md).not.toContain(created.preset.id);
    expect(md).not.toContain("/home/user/secret.png");

    // CSV: UTF-8 BOM & formula injection guard
    const csv = formatGuideLayoutPlanCsv(snap, created.nextPresets);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,1)確認用"');
    expect(escapeCsvFormulaCell("+cmd")).toBe('"\'+cmd"');
    expect(escapeCsvFormulaCell("@mail")).toBe('"\'@mail"');
    expect(csv).not.toContain(created.preset.id);
    expect(csv).not.toContain("/home/user/secret.png");

    // JSON: no internal id, no absolute path
    const exported = formatGuideLayoutPackJson(created.nextPresets, "2026-12-23T12:00:00.000Z");
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(GUIDE_LAYOUT_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id":');
    expect(exported.json).not.toContain("/home/user/secret.png");

    // 不正 JSON / 誤形式
    expect(importGuideLayoutPackJson("{oops", created.nextPresets, "skip").ok).toBe(false);
    expect(
      importGuideLayoutPackJson(
        JSON.stringify({ schema: "other", version: 1, presets: [] }),
        [],
        "skip",
      ).ok,
    ).toBe(false);

    // 3 方針 + 不正要素・既定3種衝突
    const incomingPack = JSON.stringify({
      schema: GUIDE_LAYOUT_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          label: "=SUM(1,1)確認用",
          memo: "更新版 /Users/bob/img.png",
          guides: [{ axis: "vertical", positionRatio: 0.4 }],
          visible: false,
          snapEnabled: true,
        },
        {
          label: "中央クロス",
          memo: "既定衝突",
          guides: [{ axis: "vertical", positionRatio: 0.5 }],
        },
        {
          label: "範囲外NG",
          guides: [{ axis: "vertical", positionRatio: -0.1 }],
        },
        {
          label: "軸NG",
          guides: [{ axis: "z", positionRatio: 0.5 }],
        },
        {
          label: "新規追加",
          memo: "新\u0000構成",
          guides: [{ axis: "horizontal", positionRatio: 0.25 }],
        },
      ],
    });

    const skipRes = importGuideLayoutPackJson(incomingPack, created.nextPresets, "skip", 6000);
    expect(skipRes.ok).toBe(true);
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 2,
    });
    expect(skipRes.nextPresets.find((p) => p.label === "新規追加")?.memo).toBe("新構成");

    const overwriteRes = importGuideLayoutPackJson(
      incomingPack,
      created.nextPresets,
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
    const updatedItem = overwriteRes.nextPresets.find((p) => p.label === "=SUM(1,1)確認用");
    expect(updatedItem?.visible).toBe(false);
    expect(updatedItem?.memo).not.toContain("/Users/bob/img.png");

    const renameRes = importGuideLayoutPackJson(incomingPack, created.nextPresets, "rename", 6000);
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 2,
    });
    expect(renameRes.nextPresets.some((p) => p.label === "中央クロス (2)")).toBe(true);
    expect(renameRes.nextPresets.some((p) => p.label === "=SUM(1,1)確認用 (2)")).toBe(true);
  });
});
