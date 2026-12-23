import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { ColorNodeGraphPanel } from "../features/timeline/ColorNodeGraphPanel";
import {
  addSerialNode,
  applyNodeTreeTemplate,
  type ColorNodeGraphSpec,
  cloneColorNodeGraphWithFreshIds,
  MAX_COLOR_PIPELINE_NODES,
  setGraphTopology,
  toggleNodeBypass,
  updateSerialNodeGrade,
} from "../features/timeline/colorNodeGraphEngine";
import {
  COLOR_NODE_FAVORITES_STORAGE_KEY,
  COLOR_NODE_PRESETS_STORAGE_KEY,
  clearColorNodeClipboard,
  copyColorNodeGraphToClipboard,
  countActiveColorNodeFavorites,
  deleteColorNodePreset,
  exportColorNodePresetPackJson,
  filterAndSortColorNodePresets,
  getColorNodeClipboard,
  getColorNodeClipboardSummary,
  importColorNodePresetPackJson,
  loadColorNodePresetState,
  saveColorNodePreset,
  saveColorNodePresetState,
  subscribeColorNodeClipboard,
  toggleColorNodePresetFavorite,
} from "../features/timeline/colorNodeGraphPresetStore";
import {
  colorNodeGraphActions,
  getColorNodeGraphStoreSnapshot,
} from "../features/timeline/colorNodeGraphStore";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function buildSampleParallelGraph(): ColorNodeGraphSpec {
  let g = applyNodeTreeTemplate("standard_4node");
  g = setGraphTopology(g, "parallel");
  g = toggleNodeBypass(g, "node_hsl");
  g = addSerialNode(g, "商品仕上げ");
  const serial = g.nodes.find((n) => n.kind === "serial_custom");
  if (serial) {
    g = updateSerialNodeGrade(g, serial.id, {
      exposure: 0.35,
      contrast: 0.2,
      saturation: -0.1,
      temperature: 0.15,
    });
  }
  return g;
}

describe("Issue #745: カラーノードグラフ自作構成レシピ・コピー貼付・JSON 共有", () => {
  beforeEach(() => {
    clearColorNodeClipboard();
  });

  it("シナリオ 1: 自作構成レシピの保存・お気に入り先頭固定/孤立除外・検索・削除・既定4種保護・破損復旧", () => {
    const storage = createMemoryStorage();
    let state = loadColorNodePresetState(storage);
    expect(state.presets).toHaveLength(0);

    const parallelGraph = buildSampleParallelGraph();

    // 負の検証: 空名・空白のみ・既定4テンプレート名衝突
    expect(saveColorNodePreset(state, { name: "   ", graph: parallelGraph }).ok).toBe(false);
    expect(saveColorNodePreset(state, { name: "標準4ノード構成", graph: parallelGraph }).ok).toBe(
      false,
    );
    expect(
      saveColorNodePreset(state, { name: "cinema_teal_orange", graph: parallelGraph }).ok,
    ).toBe(false);

    const savedA = saveColorNodePreset(state, {
      name: "商品撮影・肌保護",
      memo: "CMカット向け",
      graph: parallelGraph,
    });
    expect(savedA.ok).toBe(true);
    if (!savedA.ok) return;
    state = savedA.state;

    // 重複名拒否（前後空白・大文字小文字差含む）
    expect(
      saveColorNodePreset(state, { name: "  商品撮影・肌保護 ", graph: parallelGraph }).ok,
    ).toBe(false);

    const serialGraph = applyNodeTreeTemplate("standard_4node");
    const savedB = saveColorNodePreset(state, {
      name: "Night Clean",
      memo: "夜間ロケ基本",
      graph: serialGraph,
    });
    expect(savedB.ok).toBe(true);
    if (!savedB.ok) return;
    state = savedB.state;
    expect(saveColorNodePreset(state, { name: "night clean", graph: serialGraph }).ok).toBe(false);

    // お気に入り固定 → 先頭優先
    state = toggleColorNodePresetFavorite(state, savedB.preset.id);
    expect(countActiveColorNodeFavorites(state)).toBe(1);
    expect(filterAndSortColorNodePresets(state, "", false)[0]?.name).toBe("Night Clean");
    expect(filterAndSortColorNodePresets(state, "並列", false).map((p) => p.name)).toEqual([
      "商品撮影・肌保護",
    ]);
    expect(filterAndSortColorNodePresets(state, "夜間ロケ", false).map((p) => p.name)).toEqual([
      "Night Clean",
    ]);

    // 永続化 & 孤立お気に入り ID 除外
    saveColorNodePresetState(state, storage);
    storage.setItem(
      COLOR_NODE_FAVORITES_STORAGE_KEY,
      JSON.stringify([savedB.preset.id, "cng_orphan_999"]),
    );
    const reloaded = loadColorNodePresetState(storage);
    expect(reloaded.presets).toHaveLength(2);
    expect(countActiveColorNodeFavorites(reloaded)).toBe(1);
    expect(reloaded.favoriteIds).toEqual([savedB.preset.id]);

    // 既定テンプレート ID は deleteColorNodePreset で消えない
    expect(deleteColorNodePreset(reloaded, "standard_4node")).toBe(reloaded);

    // 削除時にお気に入りからも除外
    const afterDelete = deleteColorNodePreset(reloaded, savedB.preset.id);
    expect(afterDelete.presets).toHaveLength(1);
    expect(countActiveColorNodeFavorites(afterDelete)).toBe(0);

    // 破損ストレージ復旧
    storage.setItem(COLOR_NODE_PRESETS_STORAGE_KEY, "{broken");
    expect(loadColorNodePresetState(storage).presets).toEqual([]);
  });

  it("シナリオ 2: クリップ横断コピー＆貼付（ディープコピー・新ID再採番・Undo/Redo 1操作復帰・ハイライト整合）", () => {
    let notified = 0;
    const unsub = subscribeColorNodeClipboard(() => {
      notified += 1;
    });
    expect(getColorNodeClipboard()).toBeNull();
    expect(getColorNodeClipboardSummary()).toBeNull();

    const srcGraph = buildSampleParallelGraph();
    const copyRes = copyColorNodeGraphToClipboard(srcGraph);
    expect(copyRes).toEqual({ ok: true, topology: "parallel", nodeCount: 5 });
    expect(notified).toBeGreaterThanOrEqual(1);

    // コピー元の gradeDelta を破壊してもクリップボードは不変
    const srcSerial = srcGraph.nodes.find((n) => n.kind === "serial_custom");
    if (srcSerial?.gradeDelta) {
      (srcSerial.gradeDelta as { exposure: number }).exposure = 1.99;
    }
    const pasted = getColorNodeClipboard();
    expect(pasted).not.toBeNull();
    if (!pasted) return;
    expect(pasted.activeTemplateId).toBeNull();
    const pastedSerial = pasted.nodes.find((n) => n.kind === "serial_custom");
    expect(pastedSerial?.gradeDelta?.exposure).toBe(0.35);
    expect(pastedSerial?.id).not.toBe(srcSerial?.id);

    // colorNodeGraphActions.setClipGraph で 1 操作 Undo/Redo 連携確認
    const proj = "proj_test_745";
    const clipB = "clip_b_745";
    colorNodeGraphActions.applyTemplate(proj, clipB, "minimal_clean");
    const before = colorNodeGraphActions.getClipGraph(proj, clipB);
    expect(before.activeTemplateId).toBe("minimal_clean");

    colorNodeGraphActions.setClipGraph(proj, clipB, cloneColorNodeGraphWithFreshIds(pasted));
    const afterPaste = colorNodeGraphActions.getClipGraph(proj, clipB);
    expect(afterPaste.topology).toBe("parallel");
    expect(afterPaste.nodes).toHaveLength(5);
    expect(afterPaste.activeTemplateId).toBeNull();

    colorNodeGraphActions.undo(proj, clipB);
    const afterUndo = colorNodeGraphActions.getClipGraph(proj, clipB);
    expect(afterUndo.activeTemplateId).toBe("minimal_clean");
    expect(afterUndo.nodes).toHaveLength(before.nodes.length);

    colorNodeGraphActions.redo(proj, clipB);
    const afterRedo = getColorNodeGraphStoreSnapshot().graphsByKey[`${proj}::${clipB}`];
    expect(afterRedo?.topology).toBe("parallel");
    expect(afterRedo?.nodes).toHaveLength(5);

    unsub();
  });

  it("シナリオ 3: JSON 構成パック往復・ID非露出・重複3方針（既定保護・お気に入り維持）・最大8段切詰＆サニタイズ", () => {
    let state = loadColorNodePresetState(createMemoryStorage());
    expect(exportColorNodePresetPackJson(state.presets).ok).toBe(false);

    const saved = saveColorNodePreset(state, {
      name: "広告基本ノード",
      memo: "元メモ",
      graph: buildSampleParallelGraph(),
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    state = toggleColorNodePresetFavorite(saved.state, saved.preset.id);

    // 書き出し JSON に内部レシピ ID / ノード ID を一切含めない
    const exported = exportColorNodePresetPackJson(state.presets);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain("cng_");
    expect(exported.json).not.toContain("node_serial_");
    expect(exported.json).not.toContain("node_primary");

    // 破損 JSON / 構造不正拒否
    expect(importColorNodePresetPackJson(state, "{invalid", "skip").ok).toBe(false);
    expect(importColorNodePresetPackJson(state, '{"presets":"bad"}', "skip").ok).toBe(false);

    // 混在パック: 10段超過・未知種別・極端補正値・既定4種名衝突・空名
    const mixed = JSON.stringify({
      format: "shitateya-color-node-presets",
      version: 1,
      presets: [
        {
          name: "広告基本ノード",
          memo: "更新後メモ",
          topology: "parallel",
          allBypassed: true,
          nodes: [
            { kind: "primary", label: "基本", bypassed: false, removable: false },
            { kind: "unknown_kind", label: "不正", bypassed: false, removable: true },
            ...Array.from({ length: 9 }, (_, i) => ({
              kind: "serial_custom",
              label: `追加${i + 1}`,
              bypassed: i === 0,
              removable: true,
              gradeDelta: {
                exposure: 99,
                contrast: -99,
                saturation: 5,
                temperature: -5,
                tint: 3,
              },
            })),
          ],
        },
        {
          name: "標準4ノード構成",
          topology: "serial",
          nodes: [{ kind: "primary", label: "基本", bypassed: false, removable: false }],
        },
        {
          name: "   ",
          topology: "serial",
          nodes: [{ kind: "primary", label: "基本", bypassed: false, removable: false }],
        },
      ],
    });

    const skipped = importColorNodePresetPackJson(state, mixed, "skip");
    expect(skipped.ok).toBe(true);
    expect(skipped.skipped).toBe(1);
    expect(skipped.rejected).toBe(2);

    const renamed = importColorNodePresetPackJson(state, mixed, "rename");
    expect(renamed.ok).toBe(true);
    expect(renamed.added).toBe(1);
    expect(renamed.truncatedNodes).toBe(2);
    expect(renamed.state.presets.some((p) => p.name === "広告基本ノード (2)")).toBe(true);

    const overwritten = importColorNodePresetPackJson(state, mixed, "overwrite");
    expect(overwritten.ok).toBe(true);
    expect(overwritten.overwritten).toBe(1);
    expect(overwritten.rejected).toBe(2);
    expect(overwritten.truncatedNodes).toBe(2);
    expect(countActiveColorNodeFavorites(overwritten.state)).toBe(1);
    const updated = overwritten.state.presets.find((p) => p.name === "広告基本ノード");
    expect(updated?.id).toBe(saved.preset.id);
    expect(updated?.memo).toBe("更新後メモ");
    expect(updated?.graph.nodes).toHaveLength(MAX_COLOR_PIPELINE_NODES);
    const sNode = updated?.graph.nodes.find((n) => n.kind === "serial_custom");
    expect(sNode?.gradeDelta?.exposure).toBe(2);
    expect(sNode?.gradeDelta?.contrast).toBe(-1);
    expect(sNode?.gradeDelta?.saturation).toBe(1);
    expect(sNode?.gradeDelta?.temperature).toBe(-1);
    expect(sNode?.gradeDelta?.tint).toBe(1);
  });

  it("シナリオ 4: ColorNodeGraphPanel SSR 描画品質・既存 disabled:border 契約・固定色禁止・内部 ID 非露出", () => {
    const storage = createMemoryStorage();
    const graph = buildSampleParallelGraph();
    const saved = saveColorNodePreset(loadColorNodePresetState(storage), {
      name: "CM 並列トーン",
      memo: "人物主役",
      graph,
    });
    if (!saved.ok) throw new Error("save failed");
    saveColorNodePresetState(toggleColorNodePresetFavorite(saved.state, saved.preset.id), storage);

    const html = renderToStaticMarkup(
      createElement(ColorNodeGraphPanel, {
        graph,
        liveStatus: {
          primaryModified: true,
          hslEnabled: true,
          powerWindowEnabled: false,
          lutActive: false,
        },
        onSelectNode: () => {},
        onToggleNodeBypass: () => {},
        onResetNode: () => {},
        onAddSerialNode: () => {},
        onRemoveNode: () => {},
        onSetTopology: () => {},
        onApplyTemplate: () => {},
        onUpdateSerialGrade: () => {},
        defaultShareOpen: true,
        presetStorage: storage,
      }),
    );

    expect(html).toContain('data-testid="color-node-clipboard-bar"');
    expect(html).toContain('data-testid="color-node-custom-presets"');
    expect(html).toContain('data-testid="color-node-json-drawer"');
    expect(html).toContain("CM 並列トーン");
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toContain("cng_");
    expect(visibleText).not.toContain("node_serial_");
    expect(html).not.toContain("cng_");
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(html).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    const fileInputTags = html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
    for (const tag of fileInputTags) {
      expect(tag).not.toContain("disabled");
    }

    // Store source must contain zero hardcoded UI hex colors.
    const storeSrc = readFileSync(
      resolve(process.cwd(), "src/features/timeline/colorNodeGraphPresetStore.ts"),
      "utf8",
    );
    expect(storeSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });
});
