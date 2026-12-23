import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { TrackMattePanel } from "../features/timeline/TrackMattePanel";
import {
  addCustomTrackMatteRecipe,
  BUILT_IN_TRACK_MATTE_RECIPES,
  buildTrackMatteCsvReport,
  buildTrackMatteJsonPack,
  buildTrackMatteMarkdownReport,
  compareTrackMatteSnapshots,
  createEmptyInlineHistory,
  deleteCustomTrackMatteRecipe,
  filterTrackMatteRecipes,
  importTrackMatteJsonPack,
  MAX_TRACK_MATTE_INLINE_HISTORY,
  recordInlineHistory,
  redoInlineHistory,
  TRACK_MATTE_INLINE_PACK_SCHEMA,
  toggleStarTrackMatteRecipe,
  undoInlineHistory,
} from "../features/timeline/trackMatteInlinePresetStore";
import { trackMatteStoreActions } from "../features/timeline/trackMatteStore";
import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function makeClip(id: string, name: string, sourcePath: string): TimelineClipDto_Serialize {
  return {
    id,
    name,
    sourcePath,
    startMs: 0,
    durationMs: 3000,
    sourceInMs: 0,
    transform: {
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
      cropX: 0,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
    },
    adjustment: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      highlights: 0,
      shadows: 0,
    },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    audioGainDb: 0,
    muted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
  };
}

function makeStudio(): StudioStateController {
  const timeline: TimelineSnapshotDto_Serialize = {
    projectId: "proj_1143",
    width: 1920,
    height: 1080,
    fps: 30,
    totalDurationMs: 4000,
    activeMixPreset: "full_mix",
    audibleTrackIds: [],
    tracks: [
      {
        id: "v1",
        name: "Video 1",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [makeClip("clip_fill_1143", "背景映像", "/Users/dev/bg.mp4")],
        subtitleCues: [],
      },
      {
        id: "v2",
        name: "Video 2",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [makeClip("clip_matte_1143", "題字レイヤー", "/Users/dev/title.png")],
        subtitleCues: [],
      },
    ],
    duckingRules: [],
    revision: 1,
  };
  return {
    timeline,
    project: null,
    playheadMs: 0,
    selectedClipId: "clip_fill_1143",
    loadedImages: new Map(),
  } as unknown as StudioStateController;
}

describe("Issue #1143: トラックマット欄の配色統一・レシピ管理・履歴比較・共有シナリオ", () => {
  beforeEach(() => {
    trackMatteStoreActions.reset();
    trackMatteStoreActions.setIpcBridge(null);
  });

  afterEach(() => {
    trackMatteStoreActions.reset();
    trackMatteStoreActions.setIpcBridge(null);
  });

  it("シナリオ 1: 配色・ホバー・コントラスト・既存契約の静的検証を満たす", () => {
    const panelSrc = readFileSync(resolve("src/features/timeline/TrackMattePanel.tsx"), "utf-8");
    expect(panelSrc).not.toContain("hover:opacity-90");
    expect(panelSrc).toContain("enabled:hover:brightness-110");
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");
    expect(panelSrc).not.toContain("--tone-red-");
    expect(panelSrc).not.toMatch(/text-\[9(?:\.\d+)?px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-\d+/);
    expect(panelSrc).not.toContain("text-white");
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(panelSrc).toContain("text-[var(--accent-on-solid)]");

    const html = renderToStaticMarkup(
      createElement(TrackMattePanel, { studio: makeStudio(), selectedClip: null }),
    );
    expect(html).toContain('data-testid="pro-track-matte-section"');
    expect(html).toContain('data-testid="track-matte-open-studio-btn"');
    // 閉状態では重複方針ラベルを出さない
    expect(html).not.toContain("重複時の扱い:");
  });

  it("シナリオ 2: 独自レシピ保存・★先頭固定・検索・削除・既定見本保護が動作する", () => {
    let recipes = BUILT_IN_TRACK_MATTE_RECIPES.map((r) => ({ ...r }));
    const saved = addCustomTrackMatteRecipe(recipes, {
      name: "題字ソフト抜き",
      mode: "alpha",
      featherPx: 8.5,
      hideMatteSource: true,
      memo: "参照 /Users/editor/title.png 用",
    });
    expect(saved.ok).toBe(true);
    expect(saved.recipe?.memo).not.toContain("/Users/editor/title.png");
    recipes = saved.recipes;

    const saved2 = addCustomTrackMatteRecipe(recipes, {
      name: "背景くり抜き強め",
      mode: "alpha_inverted",
      featherPx: 4,
      hideMatteSource: false,
      memo: "商品紹介パート用",
    });
    expect(saved2.ok).toBe(true);
    recipes = saved2.recipes;

    const targetId = saved2.recipe?.id ?? "";
    recipes = toggleStarTrackMatteRecipe(recipes, targetId);
    expect(recipes[0]?.name).toBe("背景くり抜き強め");

    const searched = filterTrackMatteRecipes(recipes, "商品紹介");
    expect(searched).toHaveLength(1);
    expect(searched[0]?.name).toBe("背景くり抜き強め");

    // 既定見本は削除拒否
    const blocked = deleteCustomTrackMatteRecipe(recipes, BUILT_IN_TRACK_MATTE_RECIPES[0].id);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("既定");

    // 独自レシピは削除可能
    const removed = deleteCustomTrackMatteRecipe(recipes, targetId);
    expect(removed.ok).toBe(true);
    expect(removed.recipes.some((r) => r.id === targetId)).toBe(false);
  });

  it("シナリオ 3: 専用 Undo/Redo（最大50段）と A/B 比較差分が正しく動く", () => {
    let history = createEmptyInlineHistory();
    let current = {
      mode: "alpha" as const,
      featherPx: 0,
      hideMatteSource: true,
      enabled: true,
      activeCount: 1,
    };

    for (let i = 1; i <= 55; i += 1) {
      const next = { ...current, featherPx: i % 40 };
      history = recordInlineHistory(history, current, next);
      current = next;
    }
    expect(history.past).toHaveLength(MAX_TRACK_MATTE_INLINE_HISTORY);

    const undone = undoInlineHistory(history, current);
    expect(undone.target).not.toBeNull();
    expect(undone.history.past).toHaveLength(MAX_TRACK_MATTE_INLINE_HISTORY - 1);
    expect(undone.history.future).toHaveLength(1);

    const redone = redoInlineHistory(undone.history, undone.target ?? current);
    expect(redone.target?.featherPx).toBe(current.featherPx);

    const diff = compareTrackMatteSnapshots(
      { mode: "alpha", featherPx: 0, hideMatteSource: true, enabled: true, activeCount: 1 },
      {
        mode: "luma_inverted",
        featherPx: 12,
        hideMatteSource: false,
        enabled: true,
        activeCount: 2,
      },
    );
    expect(diff.diffCount).toBe(4);
    expect(diff.changedLabels).toEqual(["方式", "境界ぼかし", "型素材非表示", "適用件数"]);
  });

  it("シナリオ 4: 3形式共有（内部ID/絶対パス非露出・BOM+数式防御・0件ガード）と3方針安全取込が動作する", () => {
    const builtIns = BUILT_IN_TRACK_MATTE_RECIPES.map((r) => ({ ...r }));
    // 0件ガード
    expect(buildTrackMatteJsonPack({ recipes: builtIns }).ok).toBe(false);

    const added = addCustomTrackMatteRecipe(builtIns, {
      name: "=SUM(1,2)抜枠",
      mode: "luma",
      featherPx: 10,
      hideMatteSource: true,
      memo: "参照 /home/user/mask.png 確認",
    });
    const rows = [
      {
        clipLabel: "背景映像",
        matteSourceLabel: "題字レイヤー",
        mode: "alpha" as const,
        featherPx: 2,
        hideMatteSource: true,
        enabled: true,
      },
    ];

    const md = buildTrackMatteMarkdownReport({ rows, recipes: added.recipes });
    expect(md).toContain("トラックマット設計仕様表");
    expect(md).not.toContain("/home/user/mask.png");
    expect(md).not.toContain("clip_fill_1143");

    const csv = buildTrackMatteCsvReport({ rows, recipes: added.recipes });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,2)抜枠"');
    expect(csv).not.toContain("/home/user/mask.png");

    const jsonRes = buildTrackMatteJsonPack({ recipes: added.recipes });
    expect(jsonRes.ok).toBe(true);
    expect(jsonRes.text).toContain(TRACK_MATTE_INLINE_PACK_SCHEMA);
    expect(jsonRes.text).not.toContain('"id":');
    expect(jsonRes.text).not.toContain("/home/user/mask.png");

    // 破損 JSON / 未対応方式の拒否
    expect(importTrackMatteJsonPack("{bad", builtIns, "skip").ok).toBe(false);
    expect(
      importTrackMatteJsonPack(
        JSON.stringify({
          schema: TRACK_MATTE_INLINE_PACK_SCHEMA,
          version: 1,
          recipes: [{ name: "壊れた方式", mode: "unknown_mode", featherPx: 5 }],
        }),
        builtIns,
        "skip",
      ).ok,
    ).toBe(false);

    // 3方針テスト（skip / overwrite / rename）
    const skipRes = importTrackMatteJsonPack(jsonRes.text, added.recipes, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(1);

    const renameRes = importTrackMatteJsonPack(jsonRes.text, added.recipes, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.recipes.some((r) => r.name.includes("(2)"))).toBe(true);

    const overwriteRes = importTrackMatteJsonPack(jsonRes.text, added.recipes, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
  });
});
