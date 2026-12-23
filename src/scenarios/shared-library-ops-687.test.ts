import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserAssetLibraryClient } from "../features/library/assetLibraryClient";
import {
  ASSET_LIBRARY_CATALOG_SCHEMA,
  exportAssetLibraryToCatalogJson,
  exportAssetLibraryToCsv,
  filterEntriesByBibleAndFavorite,
  normalizeFavoriteIds,
  parseAndPlanCatalogImport,
  parseTagInput,
  pruneFavoriteIds,
  sortEntriesWithFavoritesFirst,
} from "../features/library/assetLibraryExchangeEngine";
import {
  ASSET_LIBRARY_FAVORITES_STORAGE_KEY,
  assetLibraryActions,
  getAssetLibraryState,
  MAX_STYLE_BIBLE_REFERENCES,
} from "../features/library/assetLibraryStore";

const INTERNAL_ID_PATTERN = /\b(?:lib|media)_[a-zA-Z0-9_-]+\b/;

const HEX_COLOR_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|placeholder:text)-\[#[0-9a-fA-F]{3,8}\]/;

const TAILWIND_PALETTE_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|zinc|neutral|gray|stone|black|white|amber|red|green|blue|emerald|cyan|purple|rose|sky|yellow)(?:-[0-9]{2,3})?(?:\/[0-9]{1,3})?\b/;

function parseRfc4180Csv(csv: string): string[][] {
  const clean = csv.startsWith("\uFEFF") ? csv.slice(1) : csv;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;

  while (i < clean.length) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        cell += ch;
        i += 1;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      i += 1;
    } else if (ch === "\r" && clean[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 2;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else {
      cell += ch;
      i += 1;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe("Issue #687: 共有素材ライブラリの一括整理・お気に入り／設定紐付け絞り込み・台帳入出力と取り消し", () => {
  let memoryStorage: MemoryStorage;
  const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
    const client = createBrowserAssetLibraryClient();
    assetLibraryActions.resetStore(client);
  });

  afterEach(() => {
    if (originalStorageDescriptor) {
      Object.defineProperty(globalThis, "localStorage", originalStorageDescriptor);
    }
  });

  it("複数選択（6件以上対応）による一括タグ追加・削除・星評価変更・一括削除と Undo/Redo（ID・使用作品・お気に入り完全保護）を検証する", async () => {
    const client = assetLibraryActions.getClient();
    // テスト用に6件登録（5件上限を超える複数選択一括操作を確認）
    for (let i = 1; i <= 6; i += 1) {
      await client.saveAsset({
        sourcePath: `/assets/sample_${i}.png`,
        title: `テスト素材 ${i}`,
        kind: "image",
        rating: 2,
        tags: ["初期"],
        styleSummary: `スタイル ${i}`,
        qualityNotes: `メモ ${i}`,
        sourceProject: i === 1 ? "第1話 導入" : null,
      });
    }
    const entries = await assetLibraryActions.loadEntries();
    expect(entries.length).toBeGreaterThanOrEqual(6);

    const targetSix = entries.slice(0, 6);
    const targetIds = targetSix.map((e) => e.id);
    const pinnedTarget = targetSix[0];
    assetLibraryActions.toggleFavoriteEntry(pinnedTarget.id);
    assetLibraryActions.selectAllVisibleEntries(targetIds);

    expect(getAssetLibraryState().pickedEntryIds).toHaveLength(6);
    // 既存スタイルバイブルの参照上限契約は定数5のまま維持
    expect(MAX_STYLE_BIBLE_REFERENCES).toBe(5);

    // 1. 一括タグ追加（全角読点・カンマ・空白・重複ゆれを正規化）
    expect(parseTagInput("定番、背景 背景, 共通")).toEqual(["定番", "背景", "共通"]);
    const addRes = await assetLibraryActions.batchAddTags(targetIds, "定番、背景, 定番");
    expect(addRes.updatedCount).toBe(6);
    for (const id of targetIds) {
      const e = getAssetLibraryState().entries.find((item) => item.id === id);
      expect(e?.recipe.tags).toContain("定番");
      expect(e?.recipe.tags).toContain("背景");
    }

    // 2. 一括タグ削除
    const removeRes = await assetLibraryActions.batchRemoveTags(targetIds, "初期");
    expect(removeRes.updatedCount).toBe(6);
    for (const id of targetIds) {
      const e = getAssetLibraryState().entries.find((item) => item.id === id);
      expect(e?.recipe.tags).not.toContain("初期");
    }

    // 3. 一括評価変更
    const rateRes = await assetLibraryActions.batchSetRating(targetIds, 5);
    expect(rateRes.updatedCount).toBe(6);
    for (const id of targetIds) {
      const e = getAssetLibraryState().entries.find((item) => item.id === id);
      expect(e?.recipe.rating).toBe(5);
    }

    // 4. 一括削除 → Undo で ID・使用作品履歴・お気に入りピン留めが完全復帰する
    const beforeDeleteUsedProjects = [
      ...(getAssetLibraryState().entries.find((item) => item.id === pinnedTarget.id)
        ?.usedInProjects ?? []),
    ];
    const delRes = await assetLibraryActions.batchDeleteEntries(targetIds);
    expect(delRes.updatedCount).toBe(6);
    expect(getAssetLibraryState().entries.some((item) => item.id === pinnedTarget.id)).toBe(false);
    expect(getAssetLibraryState().favoriteEntryIds).not.toContain(pinnedTarget.id);

    const undone = await assetLibraryActions.undoLibraryHistory();
    expect(undone).toBe(true);
    const restored = getAssetLibraryState().entries.find((item) => item.id === pinnedTarget.id);
    expect(restored).toBeDefined();
    expect(restored?.recipe.rating).toBe(5);
    expect(restored?.usedInProjects).toEqual(beforeDeleteUsedProjects);
    expect(getAssetLibraryState().favoriteEntryIds).toContain(pinnedTarget.id);

    // 5. Redo で再び削除され、Undo で戻せる
    expect(await assetLibraryActions.redoLibraryHistory()).toBe(true);
    expect(getAssetLibraryState().entries.some((item) => item.id === pinnedTarget.id)).toBe(false);
    expect(await assetLibraryActions.undoLibraryHistory()).toBe(true);
    expect(getAssetLibraryState().entries.some((item) => item.id === pinnedTarget.id)).toBe(true);

    // 評価変更の Undo も確認
    expect(await assetLibraryActions.undoLibraryHistory()).toBe(true);
    expect(
      getAssetLibraryState().entries.find((item) => item.id === pinnedTarget.id)?.recipe.rating,
    ).toBe(2);
  });

  it("お気に入り固定の先頭優先表示・設定資料紐付けフィルタ・破損JSON復旧・孤立ID除外を検証する", async () => {
    const entries = await assetLibraryActions.loadEntries();
    expect(entries.length).toBeGreaterThanOrEqual(3);

    // 破損したお気に入り永続化データでも安全に復旧する
    memoryStorage.setItem(ASSET_LIBRARY_FAVORITES_STORAGE_KEY, "{broken json");
    expect(normalizeFavoriteIds("{broken")).toEqual([]);

    // 削除済み素材の孤立IDは除外される
    const validId = entries[2].id;
    expect(pruneFavoriteIds([validId, "lib_ghost_deleted", ""], entries)).toEqual([validId]);

    memoryStorage.setItem(
      ASSET_LIBRARY_FAVORITES_STORAGE_KEY,
      JSON.stringify([validId, "lib_orphan_999"]),
    );
    assetLibraryActions.resetStore(assetLibraryActions.getClient());
    await assetLibraryActions.loadEntries();
    expect(getAssetLibraryState().favoriteEntryIds).toEqual([validId]);

    // 先頭優先表示
    const sorted = sortEntriesWithFavoritesFirst(entries, new Set([validId]));
    expect(sorted[0].id).toBe(validId);

    // 設定資料紐付け状態フィルタ
    const linkedSet = new Set([entries[0].id]);
    const linkedOnly = filterEntriesByBibleAndFavorite(entries, {
      onlyFavorites: false,
      favoriteIdSet: new Set([validId]),
      bibleLinkFilter: "linked",
      bibleLinkedIdSet: linkedSet,
    });
    expect(linkedOnly.map((e) => e.id)).toEqual([entries[0].id]);

    const unlinkedOnly = filterEntriesByBibleAndFavorite(entries, {
      onlyFavorites: false,
      favoriteIdSet: new Set([validId]),
      bibleLinkFilter: "unlinked",
      bibleLinkedIdSet: linkedSet,
    });
    expect(unlinkedOnly.some((e) => e.id === entries[0].id)).toBe(false);
    expect(unlinkedOnly.length).toBe(entries.length - 1);

    const favOnly = filterEntriesByBibleAndFavorite(entries, {
      onlyFavorites: true,
      favoriteIdSet: new Set([validId]),
      bibleLinkFilter: "all",
      bibleLinkedIdSet: linkedSet,
    });
    expect(favOnly.map((e) => e.id)).toEqual([validId]);
  });

  it("RFC4180 CSV 台帳および JSON カタログパックが特殊文字を崩さず、内部ID非露出・重複3モード・異常入力防御を守る", async () => {
    const client = assetLibraryActions.getClient();
    const special = await client.saveAsset({
      sourcePath: "/assets/cafe_evening.png",
      title: '夕暮れのカフェ, "特製"',
      kind: "image",
      rating: 4,
      tags: ["背景", "夕景"],
      styleSummary: "暖色\nソフトフォーカス",
      qualityNotes: '逆光の縁を"柔らかく"仕上げる',
      sourceProject: "本編 Aパート",
    });
    await assetLibraryActions.loadEntries();
    assetLibraryActions.toggleFavoriteEntry(special.id);

    const currentEntries = getAssetLibraryState().entries;
    const favSet = new Set(getAssetLibraryState().favoriteEntryIds);
    const linkedSet = new Set([special.id]);

    // 1. CSV 書き出し（BOM・RFC4180 往復・内部ID非露出）
    const csv = exportAssetLibraryToCsv(currentEntries, {
      favoriteIdSet: favSet,
      bibleLinkedIdSet: linkedSet,
      includeBom: true,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).not.toMatch(INTERNAL_ID_PATTERN);
    const parsedCsv = parseRfc4180Csv(csv);
    expect(parsedCsv).toHaveLength(currentEntries.length + 1);
    const specialRow = parsedCsv.find((r) => r[0] === '夕暮れのカフェ, "特製"');
    expect(specialRow).toBeDefined();
    expect(specialRow?.[4]).toBe("はい");
    expect(specialRow?.[5]).toBe("紐付け済み");
    expect(specialRow?.[7]).toBe("暖色\nソフトフォーカス");
    expect(specialRow?.[8]).toBe('逆光の縁を"柔らかく"仕上げる');

    // 2. JSON カタログ書き出し（内部ID非露出）
    const catalogJson = exportAssetLibraryToCatalogJson([special], {
      favoriteIdSet: favSet,
      exportedAtIso: "2026-12-23T00:00:00.000Z",
    });
    expect(catalogJson).not.toMatch(INTERNAL_ID_PATTERN);

    // 3. 異常入力防御（破損JSON・空配列・不正スキーマで既存データを消さない）
    const countBefore = getAssetLibraryState().entries.length;
    expect((await assetLibraryActions.importCatalogPack("{invalid", "skip")).ok).toBe(false);
    expect(
      (
        await assetLibraryActions.importCatalogPack(
          JSON.stringify({ schema: ASSET_LIBRARY_CATALOG_SCHEMA, assets: [] }),
          "skip",
        )
      ).ok,
    ).toBe(false);
    expect(
      (await assetLibraryActions.importCatalogPack(JSON.stringify({ schema: "wrong" }), "skip")).ok,
    ).toBe(false);
    expect(getAssetLibraryState().entries).toHaveLength(countBefore);

    // 4. サニタイズ検証（評価クランプ・非文字列/空白/重複タグ除去・不正要素カウント）
    const mixedJson = JSON.stringify({
      schema: ASSET_LIBRARY_CATALOG_SCHEMA,
      assets: [
        null,
        { title: "欠落", kind: "invalid_kind", originalFilename: "bad.bin" },
        {
          title: '夕暮れのカフェ, "特製"',
          kind: "image",
          originalFilename: "cafe_evening.png",
          rating: 99,
          tags: ["上書きタグ", 123, "   ", "上書きタグ", "新規"],
          styleSummary: "更新後サマリー",
          qualityNotes: "更新後メモ",
        },
      ],
    });

    // 重複モード: skip
    const skipRes = await assetLibraryActions.importCatalogPack(mixedJson, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.summary).toEqual({ added: 0, updated: 0, skipped: 1, invalid: 2 });
    expect(
      getAssetLibraryState().entries.find((e) => e.id === special.id)?.recipe.styleSummary,
    ).toBe("暖色\nソフトフォーカス");

    // 重複モード: overwrite（既存ID・使用作品履歴・お気に入りを完全保護！）
    const overwriteRes = await assetLibraryActions.importCatalogPack(mixedJson, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.summary).toEqual({ added: 0, updated: 1, skipped: 0, invalid: 2 });
    const overwritten = getAssetLibraryState().entries.find((e) => e.id === special.id);
    expect(overwritten?.id).toBe(special.id);
    expect(overwritten?.usedInProjects).toEqual(["本編 Aパート"]);
    expect(overwritten?.recipe.rating).toBe(5);
    expect(overwritten?.recipe.tags).toEqual(["上書きタグ", "新規"]);
    expect(overwritten?.recipe.styleSummary).toBe("更新後サマリー");
    expect(getAssetLibraryState().favoriteEntryIds).toContain(special.id);

    // 重複モード: duplicate（一意のコピー名で新規追加）
    const dupPlan = parseAndPlanCatalogImport(
      catalogJson,
      getAssetLibraryState().entries,
      "duplicate",
    );
    expect(dupPlan.ok).toBe(true);
    expect(dupPlan.summary.added).toBe(1);
    const dupRes = await assetLibraryActions.importCatalogPack(catalogJson, "duplicate");
    expect(dupRes.ok).toBe(true);
    expect(dupRes.summary.added).toBe(1);
    expect(
      getAssetLibraryState().entries.some((e) => e.title === '夕暮れのカフェ, "特製"（コピー）'),
    ).toBe(true);

    // JSON 取込の Undo も安全に動作する
    expect(await assetLibraryActions.undoLibraryHistory()).toBe(true);
    expect(
      getAssetLibraryState().entries.some((e) => e.title === '夕暮れのカフェ, "特製"（コピー）'),
    ).toBe(false);
  });

  it("新規の台帳入出力パネルに直書き hex 色および Tailwind 固定パレットカラーが含まれない", () => {
    const panelPath = resolve(process.cwd(), "src/features/library/AssetLibraryExchangePanel.tsx");
    const source = readFileSync(panelPath, "utf8");
    expect(source.match(HEX_COLOR_CLASS_PATTERN)).toBeNull();
    expect(source.match(TAILWIND_PALETTE_CLASS_PATTERN)).toBeNull();
  });
});
