import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BibleSyncPanel } from "../features/bible/BibleSyncPanel";
import type { BibleSyncEntrySnapshot } from "../features/bible/bibleSyncEngine";
import {
  addBibleSyncScope,
  BIBLE_SYNC_PACK_SCHEMA,
  BIBLE_SYNC_PACK_VERSION,
  BIBLE_SYNC_SCOPES_STORAGE_KEY,
  type BibleSyncStorageLike,
  BUILT_IN_BIBLE_SYNC_SCOPES,
  buildBibleSyncCsvLedger,
  buildBibleSyncJsonPack,
  buildBibleSyncMarkdownLedger,
  captureBibleSyncSnapshot,
  computeBibleSyncAbDiff,
  createBibleSyncHistory,
  deleteBibleSyncScope,
  filterAndSortBibleSyncScopes,
  filterBibleSyncEntries,
  hasBibleSyncInternalLeak,
  importBibleSyncJsonPack,
  loadBibleSyncScopes,
  MAX_BIBLE_SYNC_HISTORY,
  pushBibleSyncHistory,
  redoBibleSyncHistory,
  saveBibleSyncScopes,
  toggleFavoriteBibleSyncScope,
  undoBibleSyncHistory,
} from "../features/bible/bibleSyncPresetStore";
import { createEmptyBibleVersionDocument } from "../features/bible/bibleVersionEngine";

function makeMemoryStorage(): BibleSyncStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function makeSampleEntries(): BibleSyncEntrySnapshot[] {
  return [
    {
      entryId: "wb_pub_1",
      title: "主人公の服装",
      summary: "青いジャケットを着用",
      rules: [],
      details: "",
      approved: true,
      belongsToActiveScope: true,
      projectLabel: "テスト作品",
      visibility: "public",
      adoptedVersionNumber: 2,
      adoptionSourceLabelJa: "作品既定",
      pinned: false,
      revisionHash: "h1",
      disambiguationTag: "",
    },
    {
      entryId: "wb_int_2",
      title: "演出メモ",
      summary: "雨シーンの内部照明指示",
      rules: [],
      details: "",
      approved: true,
      belongsToActiveScope: true,
      projectLabel: "テスト作品",
      visibility: "internal",
      adoptedVersionNumber: 1,
      adoptionSourceLabelJa: "最新改訂",
      pinned: false,
      revisionHash: "h2",
      disambiguationTag: "音響向け",
    },
    {
      entryId: "wb_sec_3",
      title: "未公開の最終回設定",
      summary: "絶対に外部へ出してはいけない秘密展開",
      rules: [],
      details: "",
      approved: false,
      belongsToActiveScope: true,
      projectLabel: "テスト作品",
      visibility: "restricted",
      adoptedVersionNumber: 3,
      adoptionSourceLabelJa: "承認固定",
      pinned: true,
      revisionHash: "h3",
      disambiguationTag: "",
    },
  ];
}

describe("Issue #1084: 設定資料の外部連携パネル — 検索・公開区分絞込・定番スコープ・2案比較・台帳共有", () => {
  it("シナリオ 1: キーワード検索・公開区分絞り込みが正確に動作する", () => {
    const entries = makeSampleEntries();
    expect(filterBibleSyncEntries(entries, "", "all")).toHaveLength(3);
    expect(filterBibleSyncEntries(entries, "ジャケット", "all")).toHaveLength(1);
    expect(filterBibleSyncEntries(entries, "", "internal")).toHaveLength(1);
    expect(filterBibleSyncEntries(entries, "音響", "internal")).toHaveLength(1);
    expect(filterBibleSyncEntries(entries, "存在しない語", "all")).toHaveLength(0);
  });

  it("シナリオ 2: 既定安全全解除スコープを保護し、独自スコープの永続化・破損復旧・★先頭固定・検索・削除が機能する", () => {
    const storage = makeMemoryStorage();
    const initial = loadBibleSyncScopes(storage);
    expect(initial).toHaveLength(BUILT_IN_BIBLE_SYNC_SCOPES.length);

    expect(
      addBibleSyncScope(initial, {
        name: "安全全解除（既定）",
        memo: "上書き試行",
        payload: { selectedTitles: ["主人公の服装"], includeInternalNotes: false },
      }).ok,
    ).toBe(false);
    expect(deleteBibleSyncScope(initial, initial[0].id).ok).toBe(false);

    const added1 = addBibleSyncScope(initial, {
      name: "作画チーム向け",
      memo: "衣装中心 wb_secret_1 /home/user/notes.md",
      payload: { selectedTitles: ["主人公の服装"], includeInternalNotes: false },
    });
    const added2 = addBibleSyncScope(added1.presets, {
      name: "広報確認用",
      memo: "公開可資料のみ送付",
      payload: { selectedTitles: ["主人公の服装"], includeInternalNotes: true },
    });

    const saved1 = added2.presets.find((p) => p.name === "作画チーム向け");
    expect(saved1?.memo).not.toContain("wb_secret_1");
    expect(saved1?.memo).not.toContain("/home/user/");

    const pinned = toggleFavoriteBibleSyncScope(added2.presets, added1.affectedId ?? "");
    expect(saveBibleSyncScopes(pinned.presets, storage)).toBe(true);

    const reloaded = loadBibleSyncScopes(storage);
    expect(filterAndSortBibleSyncScopes(reloaded, "")[0].name).toBe("作画チーム向け");
    expect(filterAndSortBibleSyncScopes(reloaded, "広報")).toHaveLength(1);
    expect(deleteBibleSyncScope(reloaded, added2.affectedId ?? "").ok).toBe(true);

    storage.setItem(BIBLE_SYNC_SCOPES_STORAGE_KEY, "{broken");
    expect(loadBibleSyncScopes(storage)).toHaveLength(BUILT_IN_BIBLE_SYNC_SCOPES.length);
  });

  it("シナリオ 3: 専用Undo/Redo（最大50段階）と2案A/B比較（件数差・変更項目数）が機能する", () => {
    const snapA = captureBibleSyncSnapshot("案A", {
      selectedTitles: ["主人公の服装"],
      includeInternalNotes: false,
    });
    const snapB = captureBibleSyncSnapshot("案B", {
      selectedTitles: ["主人公の服装", "演出メモ"],
      includeInternalNotes: true,
    });
    const diff = computeBibleSyncAbDiff(snapA, snapB);
    expect(diff?.countDelta).toBe(1);
    expect(diff?.changedCount).toBe(2);
    expect(computeBibleSyncAbDiff(snapA, null)).toBeNull();

    let hist = createBibleSyncHistory(snapA.payload);
    hist = pushBibleSyncHistory(hist, snapA.payload);
    expect(hist.past).toHaveLength(0);
    for (let i = 1; i <= 55; i++) {
      hist = pushBibleSyncHistory(
        hist,
        { selectedTitles: [`資料${i}`], includeInternalNotes: i % 2 === 0 },
        MAX_BIBLE_SYNC_HISTORY,
      );
    }
    expect(hist.past).toHaveLength(MAX_BIBLE_SYNC_HISTORY);
    const before = hist.present;
    const undone = undoBibleSyncHistory(hist);
    expect(undone.future).toHaveLength(1);
    expect(redoBibleSyncHistory(undone).present).toEqual(before);
  });

  it("シナリオ 4: 3形式連携台帳で非公開本文・内部ID・ローカルパスを遮断し、重複3方針JSON読込が機能する", () => {
    const entries = makeSampleEntries();
    const basePresets = loadBibleSyncScopes(null);
    const currentScope = { selectedTitles: ["主人公の服装"], includeInternalNotes: false };

    const emptyPack = buildBibleSyncJsonPack({
      scopeLabel: "第1話",
      entries,
      currentScope,
      proposals: [],
      presets: basePresets,
    });
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(emptyPack.json).not.toContain("絶対に外部へ出してはいけない秘密展開");
    expect(emptyPack.json).not.toContain("雨シーンの内部照明指示");
    expect(hasBibleSyncInternalLeak(emptyPack.json)).toBe(false);

    const withCustom = addBibleSyncScope(basePresets, {
      name: "=SUM(1,2)スコープ",
      memo: "@cmd wb_99 C:\\secret\\file.txt",
      payload: currentScope,
    });

    const md = buildBibleSyncMarkdownLedger({
      scopeLabel: "第1話",
      entries,
      currentScope,
      proposals: [],
      presets: withCustom.presets,
    });
    expect(md).toContain("# 設定資料 外部連携台帳：第1話");
    expect(md).not.toContain("絶対に外部へ出してはいけない秘密展開");
    expect(md).not.toContain("雨シーンの内部照明指示");
    expect(hasBibleSyncInternalLeak(md)).toBe(false);

    const csv = buildBibleSyncCsvLedger({
      scopeLabel: "第1話",
      entries,
      currentScope,
      proposals: [],
      presets: withCustom.presets,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,2)スコープ");
    expect(csv).not.toContain("絶対に外部へ出してはいけない秘密展開");
    expect(hasBibleSyncInternalLeak(csv)).toBe(false);

    expect(importBibleSyncJsonPack("{invalid", withCustom.presets, "skip").ok).toBe(false);
    expect(
      importBibleSyncJsonPack(
        JSON.stringify({ schema: "bad", version: 99, scopes: [] }),
        withCustom.presets,
        "skip",
      ).ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      schema: BIBLE_SYNC_PACK_SCHEMA,
      version: BIBLE_SYNC_PACK_VERSION,
      scopes: [
        {
          name: "=SUM(1,2)スコープ\u0007",
          memo: "更新メモ",
          favorite: true,
          payload: { selectedTitles: ["主人公の服装", "主人公の服装"], includeInternalNotes: true },
        },
        {
          name: "安全全解除（既定）",
          memo: "既定衝突",
          payload: currentScope,
        },
      ],
    });
    expect(importBibleSyncJsonPack(incoming, withCustom.presets, "skip").skipped).toBe(2);
    const overwritten = importBibleSyncJsonPack(incoming, withCustom.presets, "overwrite");
    expect(overwritten.overwritten).toBe(1);
    expect(overwritten.skipped).toBe(1);
    const updated = overwritten.presets.find((p) => p.name === "=SUM(1,2)スコープ");
    expect(updated?.payload.selectedTitles).toEqual(["主人公の服装"]);
    expect(importBibleSyncJsonPack(incoming, withCustom.presets, "rename").renamed).toBe(2);
  });

  it("シナリオ 5: BibleSyncPanel が見出し順1→2→3・CLI/MCP略称非露出・高コントラスト・単一重複ラベルを満たす", () => {
    const html = renderToStaticMarkup(
      createElement(BibleSyncPanel, {
        context: {
          projectId: "proj_test",
          projectTitle: "テスト作品",
          seriesId: null,
          episodeId: null,
          episodeTitle: null,
        },
        allEntries: [],
        versionDocument: createEmptyBibleVersionDocument(),
      }),
    );

    expect(html).toContain('data-testid="bible-sync-ops-bar"');
    expect(html).not.toMatch(/\b(?:CLI|MCP)\b/i);
    expect(html).not.toContain("重複時の扱い");
    expect(hasBibleSyncInternalLeak(html)).toBe(false);

    const idx1 = html.indexOf("1. 有効な設定と採用版");
    const idx2 = html.indexOf("2. 外部送信の範囲選択");
    const idx3 = html.indexOf("3. 変更提案キュー");
    expect(idx1).toBeGreaterThan(-1);
    expect(idx2).toBeGreaterThan(idx1);
    expect(idx3).toBeGreaterThan(idx2);

    const src = readFileSync(
      resolve(process.cwd(), "src/features/bible/BibleSyncPanel.tsx"),
      "utf8",
    );
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);
  });
});
