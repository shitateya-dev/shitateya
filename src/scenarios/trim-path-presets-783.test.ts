import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { TrimPathPanel } from "../features/timeline/TrimPathPanel";
import {
  clearTrimPathClipboard,
  copyTrimPathSettingsToClipboard,
  countActiveTrimPathFavorites,
  createEmptyTrimPathRecipeState,
  deleteTrimPathRecipe,
  exportTrimPathPackJson,
  extractTrimPathSettings,
  filterAndSortTrimPathRecipes,
  getTrimPathClipboard,
  hasTrimPathClipboard,
  importTrimPathPackJson,
  loadTrimPathRecipeState,
  MAX_TRIM_PATH_HISTORY,
  sanitizeTrimPathSettings,
  saveTrimPathRecipe,
  saveTrimPathRecipeState,
  subscribeTrimPathClipboard,
  TRIM_PATH_FAVORITES_STORAGE_KEY,
  TRIM_PATH_PACK_FORMAT,
  TRIM_PATH_PACK_VERSION,
  TRIM_PATH_RECIPES_STORAGE_KEY,
  toggleTrimPathFavorite,
  trimPathListSignature,
} from "../features/timeline/trimPathPresetStore";
import {
  trimPathDtoToSpec,
  trimPathSpecToDto,
  trimPathStoreActions,
} from "../features/timeline/trimPathStore";
import type { TrimPathOverlayDto_Serialize } from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function makeStudioMock(
  playheadMs = 1200,
  fps = 30,
  totalDurationMs = 5000,
): StudioStateController {
  return {
    playheadMs,
    setPlayheadMs: vi.fn(),
    timeline: {
      projectId: "proj-trim-783",
      width: 1920,
      height: 1080,
      fps,
      totalDurationMs,
      activeMixPreset: "full_mix",
      audibleTrackIds: [],
      tracks: [],
      duckingRules: [],
      revision: 1,
    },
  } as unknown as StudioStateController;
}

describe("Issue #783: パスのトリミング・先端印 自作レシピ・複製・コピー貼付・専用Undo/Redo・JSON共有・10px視認性", () => {
  beforeEach(() => {
    trimPathStoreActions.reset();
    trimPathStoreActions.setIpcBridge(null);
    clearTrimPathClipboard();
  });

  afterEach(() => {
    trimPathStoreActions.reset();
    trimPathStoreActions.setIpcBridge(null);
    clearTrimPathClipboard();
  });

  it("シナリオ1: 自作経路演出レシピの保存・お気に入り固定・検索・反映/新規追加・削除・負の検証", () => {
    const storage = makeMemoryStorage();
    let rState = createEmptyTrimPathRecipeState();

    // 経路0件時は保存拒否
    expect(saveTrimPathRecipe(rState, { name: "空状態", spec: null }).ok).toBe(false);

    const route = trimPathStoreActions.addPreset("s_curve", 400);
    trimPathStoreActions.updateTrimPath(route.id, (prev) => ({
      ...prev,
      durationMs: 3200,
      drawDurationMs: 1800,
      dashed: true,
      strokeColorHex: "#ef4444",
      strokeWidthPx: 12,
      marker: { ...prev.marker, kind: "pin", sizePx: 34 },
    }));
    const edited = trimPathStoreActions.getSnapshot().trimPaths[0];

    // 負の検証: 空名・空白・既定名拒否
    expect(saveTrimPathRecipe(rState, { name: "   ", spec: edited }).ok).toBe(false);
    expect(saveTrimPathRecipe(rState, { name: "L字ルート", spec: edited }).ok).toBe(false);
    expect(saveTrimPathRecipe(rState, { name: "曲線ルート", spec: edited }).ok).toBe(false);

    const s1 = saveTrimPathRecipe(rState, {
      name: "旅番組・赤破線",
      memo: "都市間の飛行機移動演出",
      spec: edited,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    rState = s1.state;

    // ディープコピー保護: 元経路変更が保存レシピに干渉しない
    trimPathStoreActions.updateAnchor(route.id, 0, { x: 0.91 });
    expect(rState.recipes[0].settings.anchors[0].x).toBeCloseTo(0.14, 4);

    // 重複名拒否（前後空白含む）
    expect(saveTrimPathRecipe(rState, { name: " 旅番組・赤破線 ", spec: edited }).ok).toBe(false);

    const lRoute = trimPathStoreActions.addPreset("l_route", 2200);
    const s2 = saveTrimPathRecipe(rState, {
      name: "解説・強調矢印",
      memo: "図解ポイント指示",
      spec: lRoute,
    });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;
    rState = toggleTrimPathFavorite(s2.state, s1.recipe.id);

    // お気に入り先頭優先 & 検索 & 孤立ID除外
    expect(filterAndSortTrimPathRecipes(rState, "", false)[0].id).toBe(s1.recipe.id);
    expect(filterAndSortTrimPathRecipes(rState, "図解", false).map((r) => r.name)).toEqual([
      "解説・強調矢印",
    ]);
    const withOrphan = { ...rState, favoriteIds: [...rState.favoriteIds, "tpr_orphan"] };
    expect(countActiveTrimPathFavorites(withOrphan)).toBe(1);

    // 選択中経路への「反映」は名前・表示切替・開始時刻を保持しつつ設定一式と長さ・描き切り比率を反映
    trimPathStoreActions.applySettingsToTrimPath(lRoute.id, s1.recipe.settings);
    const applied = trimPathStoreActions.getSnapshot().trimPaths.find((t) => t.id === lRoute.id);
    expect(applied?.name).toBe(lRoute.name);
    expect(applied?.startMs).toBe(2200);
    expect(applied?.durationMs).toBe(3200);
    expect(applied?.drawDurationMs).toBe(1800);
    expect(applied?.dashed).toBe(true);
    expect(applied?.strokeColorHex).toBe("#ef4444");

    // 「新規追加」は再生ヘッド位置を開始時刻とし、作品尺を超えてもクランプ破損なく追加される
    const added = trimPathStoreActions.addFromSettings(s1.recipe.settings, 4800, s1.recipe.name);
    expect(added.startMs).toBe(4800);
    expect(added.durationMs).toBe(3200);
    expect(added.id).not.toBe(lRoute.id);

    // 永続化・再読込・削除・破損ストレージ復旧
    saveTrimPathRecipeState(withOrphan, storage);
    const reloaded = loadTrimPathRecipeState(storage);
    expect(reloaded.recipes).toHaveLength(2);
    expect(reloaded.favoriteIds).toEqual([s1.recipe.id]);

    const afterDel = deleteTrimPathRecipe(reloaded, s1.recipe.id);
    expect(afterDel.recipes).toHaveLength(1);
    expect(afterDel.favoriteIds).toEqual([]);

    const corrupt = makeMemoryStorage();
    corrupt.setItem(TRIM_PATH_RECIPES_STORAGE_KEY, "{bad");
    corrupt.setItem(TRIM_PATH_FAVORITES_STORAGE_KEY, "bad");
    expect(loadTrimPathRecipeState(corrupt)).toEqual({ recipes: [], favoriteIds: [] });
  });

  it("シナリオ2: 経路ワンクリック複製と設定コピー・貼付（ディープコピー・未コピー無効）", () => {
    expect(hasTrimPathClipboard()).toBe(false);
    expect(getTrimPathClipboard()).toBeNull();
    expect(trimPathStoreActions.duplicateTrimPath("missing")).toBeNull();

    const listener = vi.fn();
    const unsub = subscribeTrimPathClipboard(listener);

    const orig = trimPathStoreActions.addPreset("l_route", 300);
    const copy1 = trimPathStoreActions.duplicateTrimPath(orig.id);
    const copy2 = trimPathStoreActions.duplicateTrimPath(orig.id);
    expect(copy1?.id).not.toBe(orig.id);
    expect(copy1?.name).toBe("道順ルート 1 コピー");
    expect(copy2?.name).toBe("道順ルート 1 コピー 2");
    expect(trimPathStoreActions.getSnapshot().selectedId).toBe(copy2?.id);

    // 複製の頂点変更が元に干渉しない
    if (copy1) trimPathStoreActions.updateAnchor(copy1.id, 0, { x: 0.88 });
    expect(
      trimPathStoreActions.getSnapshot().trimPaths.find((t) => t.id === orig.id)?.anchors[0].x,
    ).toBeCloseTo(0.16, 4);

    // コピー後にコピー元を変更してもクリップボードは不変
    const settings = extractTrimPathSettings(orig);
    settings.strokeWidthPx = 14;
    copyTrimPathSettingsToClipboard(settings);
    expect(hasTrimPathClipboard()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    settings.strokeWidthPx = 77;
    const fetched = getTrimPathClipboard();
    expect(fetched?.strokeWidthPx).toBe(14);
    if (fetched && copy2) {
      trimPathStoreActions.applySettingsToTrimPath(copy2.id, fetched);
      const pasted = trimPathStoreActions.getSnapshot().trimPaths.find((t) => t.id === copy2.id);
      expect(pasted?.strokeWidthPx).toBe(14);
      expect(pasted?.name).toBe("道順ルート 1 コピー 2");
      expect(pasted?.startMs).toBe(300);
    }

    unsub();
  });

  it("シナリオ3: 専用 Undo/Redo（連続入力coalesce・DTO往復署名保持・外部切替破棄・差分再送順序・上限50）", () => {
    const calls: string[] = [];
    trimPathStoreActions.setIpcBridge({
      upsertTrimPath: async (ov) => {
        calls.push(`upsert:${ov.id}`);
      },
      removeTrimPath: async (id) => {
        calls.push(`remove:${id}`);
      },
    });

    // 空履歴ガード
    expect(trimPathStoreActions.undo()).toBe(false);
    expect(trimPathStoreActions.redo()).toBe(false);

    const r1 = trimPathStoreActions.addPreset("l_route", 0);
    // 同じ coalesceKey の連続入力は 1 つの取り消し単位にまとまる
    const baseDepth = trimPathStoreActions.getSnapshot().undoDepth;
    trimPathStoreActions.updateAnchor(r1.id, 0, { x: 0.22 });
    trimPathStoreActions.updateAnchor(r1.id, 0, { x: 0.35 });
    trimPathStoreActions.updateAnchor(r1.id, 0, { x: 0.44 });
    expect(trimPathStoreActions.getSnapshot().undoDepth).toBe(baseDepth + 1);

    // 同値の再入力は履歴を増やさない
    trimPathStoreActions.updateAnchor(r1.id, 0, { x: 0.44 });
    expect(trimPathStoreActions.getSnapshot().undoDepth).toBe(baseDepth + 1);

    // DTO 往復（undefined → null 正規化）を経た自分の編集エコーでは履歴を誤破棄しない
    const current = trimPathStoreActions.getSnapshot().trimPaths;
    const echoed = current.map((sp) => trimPathDtoToSpec(trimPathSpecToDto(sp)));
    expect(trimPathListSignature(current)).toBe(trimPathListSignature(echoed));
    trimPathStoreActions.hydrateFromTimeline(
      current.map((sp) => trimPathSpecToDto(sp) as unknown as TrimPathOverlayDto_Serialize),
    );
    expect(trimPathStoreActions.getSnapshot().undoDepth).toBe(baseDepth + 1);

    // 削除 → Undo で元 ID 復活、再送順序は「削除→更新→追加」
    const r2 = trimPathStoreActions.addPreset("callout", 500);
    trimPathStoreActions.removeTrimPath(r2.id);
    expect(trimPathStoreActions.getSnapshot().trimPaths).toHaveLength(1);
    calls.length = 0;
    expect(trimPathStoreActions.undo()).toBe(true);
    expect(trimPathStoreActions.getSnapshot().trimPaths.map((t) => t.id)).toEqual([r1.id, r2.id]);
    expect(calls).toEqual([`upsert:${r2.id}`]);

    // Redo で再び削除
    calls.length = 0;
    expect(trimPathStoreActions.redo()).toBe(true);
    expect(trimPathStoreActions.getSnapshot().trimPaths.map((t) => t.id)).toEqual([r1.id]);
    expect(calls).toEqual([`remove:${r2.id}`]);

    // 外部からの別プロジェクト内容（未知の経路）では履歴を破棄
    const foreign = {
      ...trimPathSpecToDto(r1),
      id: "foreign_route_999",
      name: "別作品ルート",
    } as unknown as TrimPathOverlayDto_Serialize;
    trimPathStoreActions.hydrateFromTimeline([foreign]);
    expect(trimPathStoreActions.getSnapshot().undoDepth).toBe(0);
    expect(trimPathStoreActions.getSnapshot().redoDepth).toBe(0);

    // 上限 50 件トリム
    trimPathStoreActions.reset();
    const seed = trimPathStoreActions.addPreset("l_route", 0);
    for (let i = 1; i <= MAX_TRIM_PATH_HISTORY + 15; i += 1) {
      trimPathStoreActions.updateTrimPath(seed.id, (prev) => ({
        ...prev,
        startMs: i * 10,
      }));
    }
    expect(trimPathStoreActions.getSnapshot().undoDepth).toBe(MAX_TRIM_PATH_HISTORY);
  });

  it("シナリオ4: JSON パック書出/取込往復・内部ID非露出・重複3方針・頂点/色/列挙サニタイズ・破損防御", () => {
    expect(exportTrimPathPackJson([]).ok).toBe(false);

    const route = trimPathStoreActions.addPreset("s_curve", 0);
    const saved = saveTrimPathRecipe(createEmptyTrimPathRecipeState(), {
      name: "夕景ルート",
      memo: "山間部移動",
      spec: route,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const state = toggleTrimPathFavorite(saved.state, saved.recipe.id);

    const exp = exportTrimPathPackJson(state.recipes);
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;
    expect(exp.json).not.toContain("tpr_");
    expect(exp.json).not.toContain("trim_path_");
    const parsed = JSON.parse(exp.json) as { format: string; version: number };
    expect(parsed.format).toBe(TRIM_PATH_PACK_FORMAT);
    expect(parsed.version).toBe(TRIM_PATH_PACK_VERSION);

    const fresh = importTrimPathPackJson(createEmptyTrimPathRecipeState(), exp.json, "skip");
    expect(fresh.ok).toBe(true);
    expect(fresh.added).toBe(1);
    expect(fresh.state.recipes[0].settings).toEqual(saved.recipe.settings);

    expect(importTrimPathPackJson(state, exp.json, "skip").skipped).toBe(1);
    const renamed = importTrimPathPackJson(state, exp.json, "rename");
    expect(renamed.added).toBe(1);
    expect(renamed.state.recipes.map((r) => r.name)).toContain("夕景ルート (2)");

    const overwritePack = JSON.stringify({
      format: TRIM_PATH_PACK_FORMAT,
      version: 1,
      recipes: [
        {
          name: "夕景ルート",
          memo: "更新メモ",
          settings: {
            durationMs: 9999999,
            drawDurationMs: 1,
            trimStartPct: 0.7,
            trimEndPct: 0.2,
            easing: "invalid_easing",
            anchors: [
              { x: -5, y: 9 },
              { x: 0.5, y: 0.5 },
            ],
            strokeColorHex: "not-a-color",
            strokeWidthPx: 999,
            lineCap: "bad",
            lineJoin: "bad",
            opacity: 5,
            marker: {
              kind: "image",
              imagePath: "",
              sizePx: 1,
              colorHex: "bad",
              rotationOffsetDeg: 999,
            },
          },
        },
        { name: "頂点1点のみ", settings: { anchors: [{ x: 0.2, y: 0.2 }] } },
        {
          name: "L字ルート",
          settings: {
            anchors: [
              { x: 0, y: 0 },
              { x: 1, y: 1 },
            ],
          },
        },
        "broken",
      ],
    });
    const over = importTrimPathPackJson(state, overwritePack, "overwrite");
    expect(over.ok).toBe(true);
    expect(over.overwritten).toBe(1);
    expect(over.rejected).toBe(3);
    expect(over.state.favoriteIds).toEqual([saved.recipe.id]);
    const st = over.state.recipes[0].settings;
    expect(st.durationMs).toBe(600000);
    expect(st.drawDurationMs).toBe(50);
    expect(st.trimEndPct).toBeGreaterThanOrEqual(st.trimStartPct);
    expect(st.anchors[0].x).toBe(0);
    expect(st.anchors[0].y).toBe(1);
    expect(st.easing).toBe("ease_in_out");
    expect(st.strokeColorHex).toBe("#38bdf8");
    expect(st.strokeWidthPx).toBe(200);
    expect(st.opacity).toBe(1);
    expect(st.marker.kind).toBe("none");
    expect(st.marker.sizePx).toBe(4);
    expect(st.marker.rotationOffsetDeg).toBe(360);

    expect(sanitizeTrimPathSettings({ anchors: [{ x: 0, y: 0 }] })).toBeNull();
    expect(importTrimPathPackJson(state, "{not-json", "skip").ok).toBe(false);
    expect(importTrimPathPackJson(state, "[]", "skip").ok).toBe(false);
  });

  it("シナリオ5: 項目文字 10px 以上・固定色/低不透明度無効ゼロ・内部ID非露出・未定義CSS変数ゼロ", () => {
    const panelSrc = readSrc("src/features/timeline/TrimPathPanel.tsx");
    const storeSrc = readSrc("src/features/timeline/trimPathStore.ts");
    const themeCss = readSrc("src/styles/theme.css");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));

    expect(panelSrc).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-\d+/);
    expect(panelSrc).not.toMatch(/hover:brightness-/);
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(storeSrc).toContain("undoDepth");

    const refs = [...panelSrc.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]);
    expect(refs.filter((v) => !definedVars.has(v))).toEqual([]);

    const storage = makeMemoryStorage();
    const r = trimPathStoreActions.addPreset("l_route", 100);
    const saved = saveTrimPathRecipe(createEmptyTrimPathRecipeState(), {
      name: "確認レシピ",
      memo: "非露出チェック",
      spec: r,
    });
    if (saved.ok) saveTrimPathRecipeState(saved.state, storage);

    const html = renderToStaticMarkup(
      createElement(TrimPathPanel, {
        studio: makeStudioMock(),
        defaultRecipesOpen: true,
        defaultShareOpen: true,
        recipeStorage: storage,
      }),
    );
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(html).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
    expect(visibleText).not.toContain("tpr_");
    expect(visibleText).not.toContain("trim_path_");
    expect(visibleText).not.toContain("shitateya-trim-path-recipes");
    const fileInputTag = html.match(/<input[^>]*accept="\.json[^"]*"[^>]*>/)?.[0] ?? "";
    expect(fileInputTag).not.toContain("disabled");
  });
});
