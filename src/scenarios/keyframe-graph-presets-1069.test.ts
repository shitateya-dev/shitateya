import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KeyframeGraphEditor } from "../features/timeline/KeyframeGraphEditor";
import { SPLINE_CURVE_PRESETS } from "../features/timeline/keyframeCurveMath";
import {
  computeKeyframeGraphDiff,
  createKeyframeGraphHistory,
  createKeyframeGraphRecipe,
  escapeCsvFormulaCell,
  filterKeyframeGraphRecipes,
  formatKeyframeGraphPackJson,
  formatKeyframeGraphPlanCsv,
  formatKeyframeGraphPlanMarkdown,
  importKeyframeGraphPackJson,
  KEYFRAME_GRAPH_HISTORY_MAX,
  KEYFRAME_GRAPH_PACK_SCHEMA,
  KEYFRAME_GRAPH_RECIPES_STORAGE_KEY,
  type KeyframeGraphSnapshot,
  loadKeyframeGraphRecipes,
  pushKeyframeGraphHistory,
  redoKeyframeGraphHistory,
  removeKeyframeGraphRecipe,
  saveKeyframeGraphRecipes,
  toggleKeyframeGraphRecipeFavorite,
  undoKeyframeGraphHistory,
} from "../features/timeline/keyframeGraphPresetStore";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function collectDefinedCssVars(themeCss: string): Set<string> {
  const vars = new Set<string>();
  const re = /(--[a-z0-9-]+)\s*:/gi;
  let m = re.exec(themeCss);
  while (m) {
    vars.add(m[1]);
    m = re.exec(themeCss);
  }
  return vars;
}

function makeSnap(overrides: Partial<KeyframeGraphSnapshot> = {}): KeyframeGraphSnapshot {
  return {
    property: "zoom",
    pointCount: 2,
    firstTimeMs: 0,
    lastTimeMs: 1000,
    firstValue: 1,
    lastValue: 1.5,
    isHold: false,
    handles: [0.42, 0, 0.58, 1],
    points: [
      { timeMs: 0, value: 1, easingKind: "ease_in_out", handles: [0.42, 0, 0.58, 1] },
      { timeMs: 1000, value: 1.5, easingKind: "linear", handles: [0, 0, 1, 1] },
    ],
    ...overrides,
  };
}

describe("Issue #1069: スプライングラフのライト配色・目盛改善と独自動きカーブ管理・履歴・2案比較・指示表共有", () => {
  it("シナリオ 1: ライト／ダーク SVG 配色統一・10px目盛・裸ホバー修正・未定義CSS変数ゼロ", () => {
    const root = resolve(process.cwd());
    const src = readFileSync(
      resolve(root, "src/features/timeline/KeyframeGraphEditor.tsx"),
      "utf8",
    );
    const themeCss = readFileSync(resolve(root, "src/styles/theme.css"), "utf8");

    for (const forbidden of [
      "bg-[var(--meter-well-bg)]",
      "#15181e",
      "#2a2f3a",
      "#222731",
      "#94a3b8",
      "#63a8eb",
      "#f0c05a",
      "#ff5a52",
      "#121418",
      'stroke={isSelected ? "#ffffff"',
      'fontSize="8"',
      "hover:brightness-",
      "text-[var(--text-muted)]",
      "--tone-red-",
    ]) {
      expect(src).not.toContain(forbidden);
    }

    expect(src).toContain("bg-[var(--bg-canvas)]");
    expect(src).toContain('fill: "var(--bg-panel)"');
    expect(src).toContain('fontSize="10"');

    const definedVars = collectDefinedCssVars(themeCss);
    const usedVars = new Set<string>();
    const varRe = /var\((--[a-z0-9-]+)\)/gi;
    let m = varRe.exec(src);
    while (m) {
      usedVars.add(m[1]);
      m = varRe.exec(src);
    }
    expect([...usedVars].filter((name) => !definedVars.has(name))).toEqual([]);
    expect(src).not.toMatch(/text-\[(?:[0-9]|9(?:\.\d+)?)px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    const clip = {
      id: "clip_1",
      assetId: "asset_1",
      trackId: "track_1",
      startMs: 0,
      durationMs: 3000,
      inPointMs: 0,
      outPointMs: 3000,
      keyframes: [
        { id: "k1", property: "zoom", timeMs: 0, value: 1.0, easing: "ease_in_out" },
        { id: "k2", property: "zoom", timeMs: 1200, value: 1.5, easing: "linear" },
      ],
    } as unknown as TimelineClipDto_Serialize;

    const html = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip,
        property: "zoom",
        playheadLocalMs: 500,
        fallbackValue: 1,
        selectedKeyframeId: "k1",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onUpdateSegmentHandles: () => {},
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
      }),
    );
    expect(html).toContain('data-testid="keyframe-graph-ops-toolbar"');
    expect(html).toContain('data-testid="keyframe-graph-plot-bg"');
    expect(html).toContain("履歴 1/50");
    expect(html).not.toContain("重複時の扱い:");
  });

  it("シナリオ 2: 独自動きカーブレシピ保存・メモ・検索・★先頭固定・6種緩急保護・破損復旧", () => {
    const storage = createMemoryStorage({
      [KEYFRAME_GRAPH_RECIPES_STORAGE_KEY]: JSON.stringify({
        version: 1,
        recipes: [
          {
            id: "saved_1",
            label: "緩やかズーム",
            memo: "冒頭タイトル用",
            property: "zoom",
            handles: [0.42, 0, 0.58, 1],
            points: [
              { timeMs: 0, value: 1, easingKind: "ease_in_out", handles: [0.42, 0, 0.58, 1] },
              { timeMs: 1000, value: 1.25, easingKind: "linear", handles: [0, 0, 1, 1] },
            ],
            favorite: false,
            updatedAt: 10,
          },
          {
            id: "bad_time",
            label: "範囲外時刻",
            property: "zoom",
            handles: [0.42, 0, 0.58, 1],
            points: [{ timeMs: -10, value: 1, easingKind: "linear", handles: [0, 0, 1, 1] }],
          },
          {
            id: "bad_handle",
            label: "範囲外ハンドル",
            property: "zoom",
            handles: [1.5, 0, 0.58, 1],
            points: [],
          },
          null,
        ],
      }),
    });

    const loaded = loadKeyframeGraphRecipes(storage);
    expect(loaded.storageCorrupt).toBe(false);
    expect(loaded.recoveredCorruptCount).toBe(3);
    expect(loaded.recipes).toHaveLength(1);

    const created = createKeyframeGraphRecipe(
      {
        label: "急接近\u0000演出",
        memo: "強調カット用 /Users/alice/ref/cut.mp4",
        property: "zoom",
        handles: [0.85, 0, 0.15, 1],
        points: [
          { timeMs: 0, value: 1, easingKind: "cubic_bezier", handles: [0.85, 0, 0.15, 1] },
          { timeMs: 800, value: 1.8, easingKind: "linear", handles: [0, 0, 1, 1] },
        ],
      },
      loaded.recipes,
      2000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.recipe.label).toBe("急接近演出");
    expect(created.recipe.memo).not.toContain("/Users/alice");

    // 既定 6 種緩急と同名は拒否
    const builtInDup = createKeyframeGraphRecipe(
      {
        label: SPLINE_CURVE_PRESETS[0].label,
        property: "zoom",
        handles: [0, 0, 1, 1],
        points: [],
      },
      created.nextRecipes,
    );
    expect(builtInDup.ok).toBe(false);

    // ★先頭固定・永続化・検索・保護削除
    const starred = toggleKeyframeGraphRecipeFavorite(created.nextRecipes, created.recipe.id);
    expect(starred[0].id).toBe(created.recipe.id);
    saveKeyframeGraphRecipes(starred, storage);
    const reloaded = loadKeyframeGraphRecipes(storage);
    expect(reloaded.recipes[0].id).toBe(created.recipe.id);

    expect(filterKeyframeGraphRecipes(reloaded.recipes, "冒頭タイトル")).toHaveLength(1);
    expect(filterKeyframeGraphRecipes(reloaded.recipes, "2点")).toHaveLength(2);
    expect(filterKeyframeGraphRecipes(reloaded.recipes, "一致なし")).toHaveLength(0);

    expect(removeKeyframeGraphRecipe(reloaded.recipes, SPLINE_CURVE_PRESETS[0].id)).toHaveLength(2);
    expect(removeKeyframeGraphRecipe(reloaded.recipes, created.recipe.id)).toHaveLength(1);

    const broken = loadKeyframeGraphRecipes(
      createMemoryStorage({ [KEYFRAME_GRAPH_RECIPES_STORAGE_KEY]: "{broken" }),
    );
    expect(broken.storageCorrupt).toBe(true);
    expect(broken.recipes).toEqual([]);
  });

  it("シナリオ 3: 専用 Undo/Redo（最大 50 ステップ・重複抑止）と 2 案 A/B 比較", () => {
    let history = createKeyframeGraphHistory(makeSnap());
    history = pushKeyframeGraphHistory(history, makeSnap());
    expect(history.entries).toHaveLength(1);

    for (let i = 1; i <= 55; i += 1) {
      history = pushKeyframeGraphHistory(
        history,
        makeSnap({
          lastTimeMs: 1000 + i * 10,
          points: [
            { timeMs: 0, value: 1, easingKind: "ease_in_out", handles: [0.42, 0, 0.58, 1] },
            { timeMs: 1000 + i * 10, value: 1.5, easingKind: "linear", handles: [0, 0, 1, 1] },
          ],
        }),
      );
    }
    expect(history.entries).toHaveLength(KEYFRAME_GRAPH_HISTORY_MAX);
    expect(history.index).toBe(KEYFRAME_GRAPH_HISTORY_MAX - 1);

    history = undoKeyframeGraphHistory(history);
    expect(history.index).toBe(KEYFRAME_GRAPH_HISTORY_MAX - 2);
    history = redoKeyframeGraphHistory(history);
    expect(history.index).toBe(KEYFRAME_GRAPH_HISTORY_MAX - 1);

    const diff = computeKeyframeGraphDiff(
      makeSnap(),
      makeSnap({
        pointCount: 3,
        lastTimeMs: 2000,
        lastValue: 2.0,
        handles: [0.1, 0.9, 0.2, 1],
      }),
    );
    expect(diff.count).toBe(4);
  });

  it("シナリオ 4: 3 形式指示表書出（BOM・数式防御・0 件ガード・ID/パス非露出）と安全 JSON 取込", () => {
    const emptyJson = formatKeyframeGraphPackJson([]);
    expect(emptyJson.ok).toBe(false);
    expect(emptyJson.error).toContain("0件");

    const res = createKeyframeGraphRecipe(
      {
        label: "=SUM(A1:A2)",
        memo: "保存先 /home/dev/anim/ref.json",
        property: "zoom",
        handles: [0.22, 1.3, 0.36, 1],
        points: [
          { timeMs: 0, value: 1, easingKind: "cubic_bezier", handles: [0.22, 1.3, 0.36, 1] },
          { timeMs: 900, value: 1.4, easingKind: "linear", handles: [0, 0, 1, 1] },
        ],
        favorite: true,
      },
      [],
      3000,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const md = formatKeyframeGraphPlanMarkdown("zoom", res.recipe.points, res.nextRecipes);
    expect(md).toContain("# キーフレーム動き指示表");
    expect(md).not.toContain("/home/dev");

    const csv = formatKeyframeGraphPlanCsv("zoom", res.recipe.points, res.nextRecipes);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(`"'=SUM(A1:A2)"`);
    expect(csv).not.toContain("/home/dev");
    expect(escapeCsvFormulaCell("@cmd")).toBe(`"'@cmd"`);

    const packed = formatKeyframeGraphPackJson(res.nextRecipes, "2026-12-23T00:00:00.000Z");
    expect(packed.ok).toBe(true);
    expect(packed.json).toContain(KEYFRAME_GRAPH_PACK_SCHEMA);
    expect(packed.json).not.toContain(`"id"`);
    expect(packed.json).not.toContain("/home/dev");

    expect(importKeyframeGraphPackJson("{bad", res.nextRecipes, "skip").ok).toBe(false);
    expect(
      importKeyframeGraphPackJson(
        JSON.stringify({ schema: "bad.v1", version: 1, recipes: [] }),
        res.nextRecipes,
        "skip",
      ).ok,
    ).toBe(false);

    const mixed = JSON.stringify({
      schema: KEYFRAME_GRAPH_PACK_SCHEMA,
      version: 1,
      recipes: [
        {
          id: "injected_id",
          label: "新規ズーム",
          memo: "参照 C:\\Users\\bob\\a.png",
          property: "zoom",
          handles: [0.3, 0.2, 0.6, 1],
          points: [{ timeMs: 0, value: 1, easingKind: "linear", handles: [0, 0, 1, 1] }],
          favorite: false,
        },
        {
          label: "=SUM(A1:A2)",
          memo: "更新後",
          property: "opacity",
          handles: [0.5, 0, 0.5, 1],
          points: [],
          favorite: false,
        },
        {
          label: SPLINE_CURVE_PRESETS[0].label,
          property: "zoom",
          handles: [0, 0, 1, 1],
          points: [],
        },
        {
          label: "不正プロパティ",
          property: "unknown_prop",
          handles: [0, 0, 1, 1],
          points: [],
        },
        {
          label: "範囲外時刻",
          property: "zoom",
          handles: [0, 0, 1, 1],
          points: [{ timeMs: 9999999, value: 1, easingKind: "linear", handles: [0, 0, 1, 1] }],
        },
        {
          label: "範囲外ハンドル",
          property: "zoom",
          handles: [1.5, 0, 1, 1],
          points: [],
        },
      ],
    });

    const skipRes = importKeyframeGraphPackJson(mixed, res.nextRecipes, "skip");
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 3,
    });
    const added = skipRes.nextRecipes.find((item) => item.label === "新規ズーム");
    expect(added?.id).not.toBe("injected_id");
    expect(added?.memo).not.toContain("C:\\Users\\bob");

    const overwriteRes = importKeyframeGraphPackJson(mixed, res.nextRecipes, "overwrite");
    expect(overwriteRes.summary).toEqual({
      added: 1,
      overwritten: 1,
      renamed: 0,
      skipped: 1,
      rejected: 3,
    });

    const renameRes = importKeyframeGraphPackJson(mixed, res.nextRecipes, "rename");
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 3,
    });
  });
});
