import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { SnsBatchExportModal } from "../features/photo/SnsBatchExportModal";
import { createDefaultSnsVariants } from "../features/photo/snsBatchExportEngine";
import {
  addSnsBundle,
  applySnsBundleToVariants,
  BUILT_IN_SNS_BUNDLES,
  buildSnsCsvReport,
  buildSnsJsonPack,
  buildSnsMarkdownReport,
  captureSnsSnapshot,
  computeSnsAbDiff,
  createSnsHistory,
  DEFAULT_SNS_BG_HEX,
  deleteSnsBundle,
  extractSnsBundlePayload,
  filterAndSortSnsBundles,
  hasSnsInternalLeak,
  importSnsJsonPack,
  loadSnsBundles,
  MAX_SNS_HISTORY,
  pushSnsHistory,
  redoSnsHistory,
  SNS_BLUR_MIN,
  SNS_BUNDLE_STORAGE_KEY,
  SNS_DIM_MAX,
  SNS_DIM_MIN,
  SNS_PACK_SCHEMA,
  SNS_PACK_VERSION,
  SNS_QUALITY_MAX,
  type SnsStorageLike,
  saveSnsBundles,
  toggleFavoriteSnsBundle,
  undoSnsHistory,
} from "../features/photo/snsBatchPresetStore";

function makeMemoryStorage(): SnsStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function makeFakeStudio(): StudioStateController {
  return {
    project: {
      id: "proj_test_1054",
      name: "春キャンペーン告知",
      canvas: { width: 1920, height: 1080 },
    },
    clientMode: "web",
    loadedImages: new Map(),
    selectedLayerId: null,
  } as unknown as StudioStateController;
}

describe("Issue #1054: SNS一括展開モーダルの展開バンドル・2案比較・履歴・納品仕様共有", () => {
  it("シナリオ 1: 既定4バンドルを保護し、独自バンドルの永続化・破損復旧・★先頭固定・検索・適用・削除が機能する", () => {
    const storage = makeMemoryStorage();
    const initial = loadSnsBundles(storage);
    expect(initial).toHaveLength(BUILT_IN_SNS_BUNDLES.length);

    const basePayload = extractSnsBundlePayload("png", 90, "zip", createDefaultSnsVariants());
    expect(
      addSnsBundle(initial, {
        name: "主要5種（標準PNG）",
        memo: "上書き試行",
        payload: basePayload,
      }).ok,
    ).toBe(false);
    expect(deleteSnsBundle(initial, initial[0].id).ok).toBe(false);

    const added1 = addSnsBundle(initial, {
      name: "春セールドラマ展開",
      memo: "LP連動 proj_secret_1 /home/user/banner.png",
      payload: {
        ...basePayload,
        format: "webp",
        quality: 84,
        variants: basePayload.variants.map((v, i) => ({
          ...v,
          enabled: i < 3,
          fitMode: i === 2 ? "blur_fill" : "cover_crop",
        })),
      },
    });
    const added2 = addSnsBundle(added1.presets, {
      name: "動画告知ライト",
      memo: "YouTube専用バナー",
      payload: basePayload,
    });

    const saved1 = added2.presets.find((p) => p.name === "春セールドラマ展開");
    expect(saved1?.memo).not.toContain("proj_secret_1");
    expect(saved1?.memo).not.toContain("/home/user/");

    const pinned = toggleFavoriteSnsBundle(added2.presets, added1.affectedId ?? "");
    expect(saveSnsBundles(pinned.presets, storage)).toBe(true);

    const reloaded = loadSnsBundles(storage);
    expect(filterAndSortSnsBundles(reloaded, "")[0].name).toBe("春セールドラマ展開");
    expect(filterAndSortSnsBundles(reloaded, "YouTube専用")).toHaveLength(1);

    const applied = applySnsBundleToVariants(
      filterAndSortSnsBundles(reloaded, "")[0].payload,
      createDefaultSnsVariants(),
    );
    expect(applied.filter((v) => v.enabled)).toHaveLength(3);
    expect(deleteSnsBundle(reloaded, added2.affectedId ?? "").ok).toBe(true);

    storage.setItem(SNS_BUNDLE_STORAGE_KEY, "{broken");
    expect(loadSnsBundles(storage)).toHaveLength(BUILT_IN_SNS_BUNDLES.length);
  });

  it("シナリオ 2: 最大50段階の専用履歴と2案A/B比較（差分項目数・サイズ数差）が機能する", () => {
    const base = extractSnsBundlePayload("png", 90, "zip", createDefaultSnsVariants());
    const alt = {
      ...base,
      format: "jpeg" as const,
      quality: 80,
      deliveryMode: "individual" as const,
      variants: base.variants.map((v, i) => ({
        ...v,
        enabled: i < 3,
        fitMode: "blur_fill" as const,
      })),
    };

    const snapA = captureSnsSnapshot("案A", base);
    const snapB = captureSnsSnapshot("案B", alt);
    const diff = computeSnsAbDiff(snapA, snapB);
    expect(diff?.enabledDelta).toBe(-2);
    expect(diff?.changedCount).toBe(5);
    expect(computeSnsAbDiff(snapA, null)).toBeNull();

    let hist = createSnsHistory(base);
    hist = pushSnsHistory(hist, base);
    expect(hist.past).toHaveLength(0);
    for (let i = 1; i <= 55; i++) {
      hist = pushSnsHistory(
        hist,
        { ...base, format: "webp", quality: Math.min(100, 10 + i) },
        MAX_SNS_HISTORY,
      );
    }
    expect(hist.past).toHaveLength(MAX_SNS_HISTORY);
    const before = hist.present;
    const undone = undoSnsHistory(hist);
    expect(undone.future).toHaveLength(1);
    expect(redoSnsHistory(undone).present).toEqual(before);
    const branched = pushSnsHistory(undone, { ...base, format: "jpeg", quality: 75 });
    expect(branched.future).toHaveLength(0);
  });

  it("シナリオ 3: 3形式納品仕様書（MD/BOM付CSV数式防御/JSON 0件案内）と重複3方針・範囲/色防御付きJSON読込", () => {
    const basePresets = loadSnsBundles(null);
    const payload = extractSnsBundlePayload("png", 90, "zip", createDefaultSnsVariants());

    const emptyPack = buildSnsJsonPack({
      baseFileName: "spring_campaign",
      payload,
      presets: basePresets,
    });
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(hasSnsInternalLeak(emptyPack.json)).toBe(false);

    const withCustom = addSnsBundle(basePresets, {
      name: "=SUM(1,2)展開",
      memo: "@cmd sns_99 C:\\secret\\a.png",
      payload,
    });

    const md = buildSnsMarkdownReport({
      baseFileName: "spring_campaign",
      payload,
      presets: withCustom.presets,
    });
    expect(md).toContain("# SNS 一括展開 納品仕様書：spring_campaign");
    expect(hasSnsInternalLeak(md)).toBe(false);

    const csv = buildSnsCsvReport({
      baseFileName: "spring_campaign",
      payload,
      presets: withCustom.presets,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,2)展開");
    expect(hasSnsInternalLeak(csv)).toBe(false);

    expect(importSnsJsonPack("{invalid", withCustom.presets, "skip").ok).toBe(false);
    expect(
      importSnsJsonPack(
        JSON.stringify({ schema: "bad", version: 99, bundles: [] }),
        withCustom.presets,
        "skip",
      ).ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      schema: SNS_PACK_SCHEMA,
      version: SNS_PACK_VERSION,
      bundles: [
        {
          name: "=SUM(1,2)展開\u0007",
          memo: "更新メモ",
          favorite: true,
          payload: {
            format: "jpeg",
            quality: 999,
            deliveryMode: "individual",
            variants: [
              {
                labelJa: "広告バナー",
                width: 99999,
                height: 10,
                enabled: true,
                fitMode: "solid_fill",
                focalX: 2.5,
                focalY: -1,
                blurRadiusPx: 1,
                backgroundColor: "invalid",
              },
            ],
          },
        },
        {
          name: "主要5種（標準PNG）",
          memo: "既定衝突",
          payload,
        },
      ],
    });

    expect(importSnsJsonPack(incoming, withCustom.presets, "skip").skipped).toBe(2);

    const overwritten = importSnsJsonPack(incoming, withCustom.presets, "overwrite");
    expect(overwritten.overwritten).toBe(1);
    expect(overwritten.skipped).toBe(1);
    const updated = overwritten.presets.find((p) => p.name === "=SUM(1,2)展開");
    expect(updated?.payload.quality).toBe(SNS_QUALITY_MAX);
    expect(updated?.payload.variants[0].width).toBe(SNS_DIM_MAX);
    expect(updated?.payload.variants[0].height).toBe(SNS_DIM_MIN);
    expect(updated?.payload.variants[0].focalX).toBe(1);
    expect(updated?.payload.variants[0].focalY).toBe(0);
    expect(updated?.payload.variants[0].blurRadiusPx).toBe(SNS_BLUR_MIN);
    expect(updated?.payload.variants[0].backgroundColor).toBe(DEFAULT_SNS_BG_HEX);

    const renamed = importSnsJsonPack(incoming, withCustom.presets, "rename");
    expect(renamed.renamed).toBe(2);
    expect(renamed.presets.some((p) => p.name.includes("主要5種（標準PNG） (2)"))).toBe(true);
  });

  it("シナリオ 4: SnsBatchExportModal が高コントラスト・単一重複ラベル・内部記号非露出・SSR安全性を満たす", () => {
    const html = renderToStaticMarkup(
      createElement(SnsBatchExportModal, {
        open: true,
        studio: makeFakeStudio(),
        onClose: () => {},
      }),
    );

    expect(html).toContain('data-testid="sns-batch-ops-bar"');
    expect(html).not.toContain("text-[var(--text-muted)]");
    expect(html).not.toContain("重複時の扱い");
    expect(hasSnsInternalLeak(html)).toBe(false);

    const src = readFileSync(
      resolve(process.cwd(), "src/features/photo/SnsBatchExportModal.tsx"),
      "utf8",
    );
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);
  });
});
