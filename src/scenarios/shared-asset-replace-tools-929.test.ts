import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { createEmptyBibleVersionDocument } from "../features/bible/bibleVersionEngine";
import { SharedAssetReplacePanel } from "../features/library/SharedAssetReplacePanel";
import {
  type AssetReplaceHistoryEntry,
  type AssetVersionRecord,
  type BibleSampleImpactItem,
  clearSharedAssetReplaceDoc,
  createAssetRevision,
  createEmptySharedAssetReplaceDoc,
  type DiscoveredAssetUsage,
  type OutputCombinationRow,
  setUsagePinned,
} from "../features/library/sharedAssetReplaceEngine";
import {
  CSV_UTF8_BOM,
  createEmptyReplaceUndoStack,
  escapeCsvCell,
  exportSharedAssetReplaceCsv,
  exportSharedAssetReplaceJson,
  exportSharedAssetReplaceMarkdown,
  filterAssetHistory,
  filterAssetUsages,
  importSharedAssetReplacePlan,
  pushReplaceUndoSnapshot,
  redoReplaceDoc,
  SHARED_ASSET_REPLACE_HISTORY_LIMIT,
  SHARED_ASSET_REPLACE_PACK_SCHEMA,
  toSafeFileLabel,
  undoReplaceDoc,
} from "../features/library/sharedAssetReplaceExport";
import type { AssetLibraryEntryDto_Serialize } from "../generated/bindings";

function makeSampleAsset(): AssetLibraryEntryDto_Serialize {
  return {
    id: "asset_logo_secret",
    title: "番組メインロゴ",
    kind: "image",
    originalFilename: "logo_v1.png",
    storedRelPath: "/Users/producer/secret/logo_v1.png",
    companionRelPaths: [],
    thumbnailRelPath: null,
    thumbnailUri: null,
    fileSizeBytes: 2048,
    geometry: null,
    recipe: {
      language: "prompt",
      prompt: "",
      script: "",
      styleSummary: "",
      qualityNotes: "",
      tags: [],
      rating: 4,
    },
    createdAtIso: "2026-12-23T00:00:00Z",
    updatedAtIso: "2026-12-23T00:00:00Z",
    usedInProjects: [],
  };
}

function makeFixtures() {
  const usages: DiscoveredAssetUsage[] = [
    {
      usageKey: "top::v1::clip_ep1",
      scope: "top_level",
      projectId: "proj_secret",
      trackId: "track_v1",
      trackName: "V1",
      clipId: "clip_ep1",
      clipName: "第1話 冒頭",
      compoundId: null,
      compoundName: null,
      episodeLabel: "第1話",
      sceneLabel: "冒頭タイトル",
      displayLabel: "第1話・冒頭タイトル",
      sourcePath: "/home/dev/private/logo_v1.png",
      adoptedVersionId: "av_asset_logo_v1",
      adoptedVersionLabel: "v1",
      pinned: true,
      updatedReason: "承認済みのため固定",
    },
    {
      usageKey: "compound::cmp_1::track_v1::clip_ep2",
      scope: "compound",
      projectId: "proj_secret",
      trackId: "track_v1",
      trackName: "V1",
      clipId: "clip_ep2",
      clipName: "予告ロゴ",
      compoundId: "cmp_1",
      compoundName: "予告バンパー",
      episodeLabel: "第2話",
      sceneLabel: "予告バンパー › 予告ロゴ",
      displayLabel: "第2話 › 予告バンパーの中（予告ロゴ）",
      sourcePath: "C:\\Users\\alice\\logo_v2.png",
      adoptedVersionId: "av_asset_logo_v2",
      adoptedVersionLabel: "v2",
      pinned: false,
      updatedReason: "=SUM(1,2) リニューアル反映",
    },
  ];
  const versions: AssetVersionRecord[] = [
    {
      versionId: "av_asset_logo_v1",
      assetId: "asset_logo_secret",
      versionNumber: 1,
      label: "v1",
      sourcePath: "/home/dev/private/logo_v1.png",
      displayName: "logo_v1.png",
      changeReason: "初期登録版",
      createdAtIso: "2026-12-23T00:00:00Z",
    },
    {
      versionId: "av_asset_logo_v2",
      assetId: "asset_logo_secret",
      versionNumber: 2,
      label: "v2",
      sourcePath: "file:///tmp/logo_v2.png",
      displayName: "logo_v2.png",
      changeReason: "第2話から刷新",
      createdAtIso: "2026-12-23T01:00:00Z",
    },
  ];
  const combination: OutputCombinationRow[] = usages.map((u) => ({
    usageKey: u.usageKey,
    displayLabel: u.displayLabel,
    episodeLabel: u.episodeLabel,
    sourcePath: u.sourcePath,
    versionLabel: u.adoptedVersionLabel,
    pinned: u.pinned,
  }));
  const history: AssetReplaceHistoryEntry[] = [
    {
      id: "arh_12345",
      projectId: "proj_secret",
      assetId: "asset_logo_secret",
      assetTitle: "番組メインロゴ",
      targetVersionId: "av_asset_logo_v2",
      targetVersionLabel: "v2",
      reason: "第2話予告のロゴ刷新",
      createdAtIso: "2026-12-23T01:00:00Z",
      affectedUsageKeys: [usages[1].usageKey],
      affectedUsageLabels: [usages[1].displayLabel],
      beforeVersionByUsage: { [usages[1].usageKey]: "av_asset_logo_v1" },
      afterVersionByUsage: { [usages[1].usageKey]: "av_asset_logo_v2" },
      beforeSourceByUsage: { [usages[1].usageKey]: "/home/dev/private/logo_v1.png" },
      afterSourceByUsage: { [usages[1].usageKey]: "C:\\Users\\alice\\logo_v2.png" },
      reverted: false,
      revertedAtIso: null,
    },
  ];
  const bibleImpacts: BibleSampleImpactItem[] = [
    {
      entryId: "wb_entry_1",
      entryTitle: "番組標準ロゴ規定",
      currentVersionLabel: "v1",
      sampleRoleLabel: "正面見本",
      adoptions: [
        {
          recordId: "rec_1",
          scopeTitle: "第1話",
          adoptedVersionLabel: "v1",
          approved: true,
          pinned: true,
          statusLabel: "承認済み・公開",
        },
      ],
    },
  ];
  return { usages, versions, combination, history, bibleImpacts };
}

describe("Issue #929: 共有素材差し替え確認の無効表示統一・絞込・専用履歴・3形式共有シナリオ", () => {
  it("シナリオ 1: 無効透過と裸ホバーがゼロになり、既存契約を保ったまま描画される", () => {
    clearSharedAssetReplaceDoc();
    const asset = makeSampleAsset();
    const studio = {
      project: { id: "proj_demo", name: "デモ作品" },
      timeline: null,
    } as unknown as StudioStateController;

    const html = renderToStaticMarkup(
      createElement(SharedAssetReplacePanel, {
        asset,
        allAssets: [asset],
        studio,
        bibleEntries: [],
        bibleVersionDoc: createEmptyBibleVersionDocument(),
      }),
    );

    expect(html).toContain('data-testid="asset-replace-history-undo-btn"');
    expect(html).toContain('data-testid="asset-replace-history-redo-btn"');
    expect(html).toContain('data-testid="asset-replace-filter-bar"');
    expect(html).toContain("disabled:text-[var(--text-secondary)]");
    expect(html).not.toContain("disabled:opacity-45");
    expect(html).not.toContain("disabled:opacity-40");
    expect(html).not.toContain("text-[9.5px]");

    const src = fs.readFileSync(
      path.resolve(__dirname, "../features/library/SharedAssetReplacePanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/bg-\[#|text-\[#/);
  });

  it("シナリオ 2: 使用箇所および更新履歴の語句検索・状態絞り込み・一致件数が機能する", () => {
    const { usages, history } = makeFixtures();
    const pinnedLabels = new Set(usages.filter((u) => u.pinned).map((u) => u.displayLabel));

    expect(
      filterAssetUsages(usages, { query: "", status: "all", hasBibleImpact: true }),
    ).toHaveLength(2);
    expect(
      filterAssetUsages(usages, { query: "", status: "pinned", hasBibleImpact: true }),
    ).toHaveLength(1);
    expect(
      filterAssetUsages(usages, { query: "", status: "unpinned", hasBibleImpact: true }),
    ).toHaveLength(1);
    expect(
      filterAssetUsages(usages, { query: "予告", status: "all", hasBibleImpact: false }),
    ).toHaveLength(1);
    expect(
      filterAssetUsages(usages, { query: "", status: "bible_impact", hasBibleImpact: false }),
    ).toHaveLength(0);

    expect(
      filterAssetHistory(history, {
        query: "刷新",
        status: "unpinned",
        pinnedUsageLabels: pinnedLabels,
        hasBibleImpact: true,
      }),
    ).toHaveLength(1);
    expect(
      filterAssetHistory(history, {
        query: "",
        status: "pinned",
        pinnedUsageLabels: pinnedLabels,
        hasBibleImpact: true,
      }),
    ).toHaveLength(0);
  });

  it("シナリオ 3: 専用 Undo/Redo（上限 50 段）が固定済み保護を損なわずに前後往復できる", () => {
    const asset = makeSampleAsset();
    const { usages } = makeFixtures();
    let doc = createEmptySharedAssetReplaceDoc();
    let stack = createEmptyReplaceUndoStack();

    // 55 回バージョン作成しても履歴は上限 50 段
    for (let i = 0; i < SHARED_ASSET_REPLACE_HISTORY_LIMIT + 5; i += 1) {
      const next = createAssetRevision(doc, "proj_demo", asset, {
        sourcePath: `assets/logo_r${i + 2}.png`,
        changeReason: `改訂 ${i + 2}`,
      });
      if (next.ok) {
        stack = pushReplaceUndoSnapshot(stack, doc, `改訂 ${i + 2}`);
        doc = next.doc;
      }
    }
    expect(stack.past.length).toBe(SHARED_ASSET_REPLACE_HISTORY_LIMIT);

    // 固定操作を積んで Undo / Redo
    const pinnedDoc = setUsagePinned(doc, "proj_demo", usages[1], true);
    stack = pushReplaceUndoSnapshot(stack, doc, "固定切替");
    const undone = undoReplaceDoc(stack, pinnedDoc);
    expect(undone).not.toBeNull();
    expect(undone?.nextDoc.projects.proj_demo?.bindingsByUsage[usages[1].usageKey]).toBeUndefined();
    const redone = undone ? redoReplaceDoc(undone.nextStack, undone.nextDoc) : null;
    expect(redone).not.toBeNull();
    expect(redone?.nextDoc.projects.proj_demo?.bindingsByUsage[usages[1].usageKey]?.pinned).toBe(
      true,
    );
  });

  it("シナリオ 4: 3形式書き出しに内部ID・絶対パスが非露出かつCSV数式防御が機能し、JSON取り込みが重複3方針・保護優先・破損防御を満たす", () => {
    const { usages, versions, combination, history, bibleImpacts } = makeFixtures();
    const input = {
      assetTitle: "番組メインロゴ",
      versions,
      usages,
      combination,
      history,
      bibleImpacts,
    };

    expect(toSafeFileLabel("/home/dev/private/logo_v1.png")).toBe("logo_v1.png");
    expect(toSafeFileLabel("C:\\Users\\alice\\logo_v2.png")).toBe("logo_v2.png");
    expect(escapeCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");

    const md = exportSharedAssetReplaceMarkdown(input);
    const csv = exportSharedAssetReplaceCsv(input);
    const json = exportSharedAssetReplaceJson(input);

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv).toContain("'=SUM(1,2)");
    expect(json).toContain(SHARED_ASSET_REPLACE_PACK_SCHEMA);

    const leakPattern =
      /versionId|usageKey|trackId|clipId|compoundId|projectId|assetId|entryId|recordId|"id"\s*:|av_|arh_|top::|compound::|wb_|\/home\/dev|\/Users\/producer|C:\\Users\\alice|file:\/\//;
    expect(md).not.toMatch(leakPattern);
    expect(csv).not.toMatch(leakPattern);
    expect(json).not.toMatch(leakPattern);

    // JSON 共有取り込み（skip / overwrite / rename + 既存固定保護 + 破損防御）
    let doc = createEmptySharedAssetReplaceDoc();
    doc = setUsagePinned(doc, "proj_demo", usages[0], true);

    const maliciousJson = JSON.stringify({
      schema: SHARED_ASSET_REPLACE_PACK_SCHEMA,
      usages: [
        {
          scene: usages[0].displayLabel,
          pinned: false,
          reason: "/home/dev/secret.png\u0007メモ",
        },
        {
          scene: "未登録の別場面",
          pinned: false,
          reason: "別名候補テスト",
        },
      ],
    });

    const skipped = importSharedAssetReplacePlan(doc, "proj_demo", usages, maliciousJson, "skip");
    expect(skipped.ok).toBe(true);
    expect(skipped.skippedCount).toBe(2);

    const renamed = importSharedAssetReplacePlan(doc, "proj_demo", usages, maliciousJson, "rename");
    expect(renamed.ok).toBe(true);
    expect(renamed.renamedCount).toBe(2);

    const overwritten = importSharedAssetReplacePlan(
      doc,
      "proj_demo",
      usages,
      maliciousJson,
      "overwrite",
    );
    expect(overwritten.ok).toBe(true);
    // すでに固定済みの場面は false を受け取っても解除されない（保護優先）
    expect(
      overwritten.nextDoc.projects.proj_demo?.bindingsByUsage[usages[0].usageKey]?.pinned,
    ).toBe(true);
    expect(
      overwritten.nextDoc.projects.proj_demo?.bindingsByUsage[usages[0].usageKey]?.updatedReason,
    ).toBe("secret.pngメモ");

    expect(importSharedAssetReplacePlan(doc, "proj_demo", usages, "{broken", "skip").ok).toBe(
      false,
    );
    expect(
      importSharedAssetReplacePlan(
        doc,
        "proj_demo",
        usages,
        JSON.stringify({ schema: "bad.v1", usages: [] }),
        "skip",
      ).ok,
    ).toBe(false);
  });
});
