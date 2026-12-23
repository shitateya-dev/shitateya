import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LayerCompsPanel } from "../features/layers/LayerCompsPanel";
import {
  captureLayerComp,
  computeLayerCompPairDiff,
  computeLayerCompStructuredDiff,
  filterLayerComps,
  moveLayerComp,
  normalizeLayerCompStatus,
  stepLayerComp,
  updateLayerCompMeta,
} from "../features/layers/layerCompsEngine";
import {
  exportLayerCompsToCsv,
  exportLayerCompsToJson,
  exportLayerCompsToMarkdown,
  importLayerCompsFromJson,
  parseLayerCompsCsvRecords,
} from "../features/layers/layerCompsExchangeEngine";
import type { LayerDto_Serialize } from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

function makeLayer(
  overrides: Partial<LayerDto_Serialize> & { id: string; name: string },
): LayerDto_Serialize {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: "shape",
    visible: overrides.visible ?? true,
    opacity: overrides.opacity ?? 1,
    blendMode: overrides.blendMode ?? "normal",
    locked: false,
    parentId: null,
    transform: overrides.transform ?? {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    },
    adjustments: null,
    mask: null,
    effects: [],
    textSpec: null,
    shapeSpec: null,
    fillHex: null,
    assetRef: null,
    sourcePath: null,
    adjustment: null,
  } as unknown as LayerDto_Serialize;
}

describe("Issue #701: 構成バリエーション案の検索・承認状態・並び替え・層別差分・仕様書＆JSON交換・専用Undo", () => {
  it("シナリオ 1: 提案メモ・承認ステータス・検索・絞り込み・旧形式互換が成立する", () => {
    const layers = [makeLayer({ id: "layer_bg_01", name: "背景" })];
    const compA = captureLayerComp("第一案", layers, {
      status: "approved",
      note: "クライアントA向け・赤強調",
    });
    const compB = captureLayerComp("別色案", layers, {
      status: "proposed",
      note: "SNS向け青トーン",
    });
    // status 異常値は draft に補正
    expect(normalizeLayerCompStatus("invalid")).toBe("draft");
    const compC = updateLayerCompMeta(captureLayerComp("試作案", layers), {
      status: "invalid" as "draft",
      note: "  社内確認用  ",
    });
    expect(compC.status).toBe("draft");
    expect(compC.note).toBe("社内確認用");

    const all = [compA, compB, compC];
    expect(filterLayerComps(all, { query: "  赤強調  " }).map((c) => c.name)).toEqual(["第一案"]);
    expect(filterLayerComps(all, { query: "別色" }).map((c) => c.name)).toEqual(["別色案"]);
    expect(filterLayerComps(all, { statusFilter: "approved" }).map((c) => c.name)).toEqual([
      "第一案",
    ]);
    expect(filterLayerComps(all, { query: "存在しない", statusFilter: "all" })).toEqual([]);
  });

  it("シナリオ 2: プレゼン順の上下並び替えと前後送り連携（先頭/末尾境界保護）が成立する", () => {
    const layers = [makeLayer({ id: "layer_1", name: "見出し" })];
    const a = captureLayerComp("案A", layers, { id: "comp_a" });
    const b = captureLayerComp("案B", layers, { id: "comp_b" });
    const c = captureLayerComp("案C", layers, { id: "comp_c" });

    // 先頭の上移動・末尾の下移動は no-op
    expect(moveLayerComp([a, b, c], "comp_a", -1).map((x) => x.id)).toEqual([
      "comp_a",
      "comp_b",
      "comp_c",
    ]);
    expect(moveLayerComp([a, b, c], "comp_c", 1).map((x) => x.id)).toEqual([
      "comp_a",
      "comp_b",
      "comp_c",
    ]);

    const reordered = moveLayerComp([a, b, c], "comp_c", -1);
    expect(reordered.map((x) => x.name)).toEqual(["案A", "案C", "案B"]);
    // 前後送りも並び替え後の順序で巡回
    expect(stepLayerComp(reordered, "comp_a", 1)?.name).toBe("案C");
    expect(stepLayerComp(reordered, "comp_c", 1)?.name).toBe("案B");
    expect(stepLayerComp(reordered, "comp_a", -1)?.name).toBe("案B");
  });

  it("シナリオ 3: 層ごとの構造化差分プレビュー（現在状態・比較対象案・欠損層警告・内部 ID 非露出）が成立する", () => {
    const baseLayers = [
      makeLayer({ id: "layer_secret_bg", name: "背景写真", visible: true, opacity: 1 }),
      makeLayer({ id: "layer_secret_del", name: "旧ロゴ帯", visible: true, opacity: 0.8 }),
    ];
    const compSaved = captureLayerComp("A案", baseLayers, { id: "comp_secret_1" });
    const currentLayers = [
      makeLayer({
        id: "layer_secret_bg",
        name: "背景写真",
        visible: false,
        opacity: 0.5,
        blendMode: "multiply",
        transform: {
          offsetX: 120,
          offsetY: -40,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          flipX: false,
          flipY: false,
        },
      }),
    ];

    const diff = computeLayerCompStructuredDiff(compSaved, currentLayers);
    expect(diff.changedCount).toBe(1);
    expect(diff.missingCount).toBe(1);
    const changed = diff.items.find((i) => i.kind === "changed");
    expect(changed?.layerName).toBe("背景写真");
    expect(changed?.changes.join(" ")).toContain("表示:");
    expect(changed?.changes.join(" ")).toContain("不透明度:");
    expect(changed?.changes.join(" ")).toContain("合成:");
    expect(changed?.changes.join(" ")).toContain("位置:");

    const missing = diff.items.find((i) => i.kind === "missing");
    expect(missing?.layerName).toBe("旧ロゴ帯");
    expect(JSON.stringify(diff)).not.toContain("layer_secret_del");
    expect(JSON.stringify(diff)).not.toContain("layer_secret_bg");

    // 案同士の比較
    const compCurrent = captureLayerComp("B案", currentLayers, { id: "comp_secret_2" });
    const pairDiff = computeLayerCompPairDiff(compSaved, compCurrent, currentLayers);
    expect(pairDiff.changedCount).toBe(1);
    expect(pairDiff.missingCount).toBe(1);
  });

  it("シナリオ 4: Markdown/CSV/JSON 3 形式書き出しと JSON 重複解決 3 モード・サニタイズ・欠損層ガードが成立する", () => {
    const layers = [makeLayer({ id: "layer_main_01", name: "見出し文字", opacity: 0.9 })];
    const comp = captureLayerComp("案A | 強調版", layers, {
      id: "comp_internal_999",
      status: "proposed",
      note: 'カンマ, 引用符"、改行\nありメモ',
    });

    // Markdown: パイプと改行エスケープ・内部 ID 非露出
    const md = exportLayerCompsToMarkdown([comp]);
    expect(md).toContain("案A \\| 強調版");
    expect(md).not.toContain("comp_internal_999");
    expect(md).not.toContain("layer_main_01");
    const row = md.split("\n").find((l) => l.startsWith("| 1 |"));
    expect(row).toBeDefined();
    expect((row ?? "").match(/(?<!\\)\|/g) ?? []).toHaveLength(7);

    // CSV: UTF-8 BOM + RFC4180 往復一致・内部 ID 非露出
    const csv = exportLayerCompsToCsv([comp]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).not.toContain("comp_internal_999");
    const parsed = parseLayerCompsCsvRecords(csv);
    expect(parsed).toHaveLength(2);
    expect(parsed[1][1]).toBe("案A | 強調版");
    expect(parsed[1][3]).toBe('カンマ, 引用符"、改行\nありメモ');

    // JSON 往復・内部 ID 非露出
    const json = exportLayerCompsToJson([comp], layers);
    expect(json).not.toContain("comp_internal_999");
    expect(json).not.toContain("layer_main_01");

    // skip / overwrite / rename
    const skipRes = importLayerCompsFromJson(json, [comp], layers, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(1);

    const badAndMissingJson = JSON.stringify({
      version: 1,
      comps: [
        {
          name: "案A | 強調版",
          status: "invalid_status",
          note: "上書き更新メモ",
          layers: [
            { layerName: "見出し文字", visible: false, opacity: 99 },
            { layerName: "存在しない層", visible: true, opacity: -2 },
          ],
        },
        { name: "" }, // 無効
      ],
    });
    const overwriteRes = importLayerCompsFromJson(badAndMissingJson, [comp], layers, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.updatedCount).toBe(1);
    expect(overwriteRes.invalidCount).toBe(1);
    expect(overwriteRes.missingLayerRefCount).toBe(1);
    // 元の ID と順序を保持しつつ、status/opacity が安全に補正される
    expect(overwriteRes.comps[0].id).toBe("comp_internal_999");
    expect(overwriteRes.comps[0].status).toBe("draft");
    expect(overwriteRes.comps[0].layers[0].opacity).toBe(1);
    expect(overwriteRes.comps[0].layers[1].opacity).toBe(0);

    const renameRes = importLayerCompsFromJson(json, [comp], layers, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.addedCount).toBe(1);
    expect(renameRes.comps.some((c) => c.name === "案A | 強調版（取込）")).toBe(true);

    // 破損 JSON / 空入力ガード
    expect(importLayerCompsFromJson("", [comp], layers, "skip").ok).toBe(false);
    expect(importLayerCompsFromJson("{broken", [comp], layers, "skip").ok).toBe(false);
  });

  it("シナリオ 5: 直書き暗色 hex・Tailwind 固定パレット・text-[9px]・内部 ID 露出がない", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/features/layers/LayerCompsPanel.tsx"),
      "utf-8",
    );
    const tailwindColorClassRe =
      /\b(?:bg|text|border|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/;
    expect(src).not.toMatch(tailwindColorClassRe);
    expect(src).not.toContain("#2b2318");
    expect(src).not.toContain("#f3cb83");
    expect(src).not.toContain("#e0a84f");
    expect(src).not.toContain("text-[9px]");

    const html = renderToStaticMarkup(
      createElement(LayerCompsPanel, {
        projectId: "proj_701",
        layers: [makeLayer({ id: "layer_hidden_1", name: "メイン写真" })],
        comps: [
          captureLayerComp("第一案", [makeLayer({ id: "layer_hidden_1", name: "メイン写真" })], {
            id: "comp_hidden_1",
            status: "approved",
            note: "採用決定",
          }),
        ],
        activeCompId: "comp_hidden_1",
        onChangeComps: () => {},
        onActiveCompChange: () => {},
        onToggleVisibility: () => {},
        onSetOpacity: () => {},
        onUpdateTransform: () => {},
      }),
    );
    expect(html).toContain("採用決定");
    expect(html).toContain("承認済");
    expect(html).toContain("仕様・共有");
  });
});
