import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LutBrowserPanel } from "../features/color/LutBrowserPanel";
import {
  getStudioLutPack,
  type ParsedLut,
  parseCubeLut,
  STUDIO_LUT_CATALOG,
} from "../features/color/lutCubeEngine";
import {
  checkLutTitleConflict,
  exportLutCollectionToJson,
  filterAndSortLuts,
  getLutPresetState,
  LUT_COLLECTION_SCHEMA,
  LUT_PRESET_STORAGE_KEY,
  lutPresetActions,
  pruneOrphanedLutIds,
} from "../features/color/lutPresetStore";

const HEX_COLOR_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|placeholder:text)-\[#[0-9a-fA-F]{3,8}\]/;

const TAILWIND_PALETTE_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|zinc|neutral|gray|stone|black|white|amber|red|green|blue|emerald|cyan|purple|rose|sky|yellow)(?:-[0-9]{2,3})?(?:\/[0-9]{1,3})?\b/;

const SAMPLE_CUBE_2X2 = [
  'TITLE "Sunset Test"',
  "LUT_3D_SIZE 2",
  "0.0 0.0 0.0",
  "1.0 0.1 0.0",
  "0.0 0.9 0.1",
  "1.0 0.95 0.1",
  "0.0 0.0 0.9",
  "1.0 0.1 0.9",
  "0.0 0.9 1.0",
  "1.0 1.0 1.0",
].join("\n");

const SAMPLE_CUBE_ALT_2X2 = [
  'TITLE "Cool Test"',
  "LUT_3D_SIZE 2",
  "0.0 0.05 0.1",
  "0.85 0.1 0.1",
  "0.0 0.85 0.2",
  "0.9 0.9 0.2",
  "0.0 0.1 1.0",
  "0.9 0.1 1.0",
  "0.0 0.95 1.0",
  "0.95 1.0 1.0",
].join("\n");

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

function makeSampleCustomLut(id = "custom-sunset", title = "Sunset Look"): ParsedLut {
  const res = parseCubeLut(SAMPLE_CUBE_2X2, {
    id,
    fallbackTitle: title,
    source: "custom",
    category: "custom",
    description: "夕景CM向け",
  });
  if (!res.ok) throw new Error(res.message);
  return { ...res.lut, title };
}

describe("Issue #699: 色調整ルック一覧の検索・並び替え・お気に入り・用途メモ・独自ルック整理・コレクション共有", () => {
  let memoryStorage: MemoryStorage;
  const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
    lutPresetActions.resetStore(false);
  });

  afterEach(() => {
    if (originalStorageDescriptor) {
      Object.defineProperty(globalThis, "localStorage", originalStorageDescriptor);
    }
  });

  it("名称・英語サブ名・用途メモの横断検索、並び替え4種、お気に入り固定・破損復旧・孤立ID除外を検証する", () => {
    const builtins = getStudioLutPack();
    const custom = makeSampleCustomLut();
    const all = [custom, ...builtins];

    lutPresetActions.setUsageNote("kodak-2383", "A社ブランド冬CM 承認済み");
    lutPresetActions.toggleFavorite("fuji-eterna");
    lutPresetActions.recordUsed("teal-orange", 2000);
    lutPresetActions.recordUsed("kodak-2383", 1000);

    const s = getLutPresetState();
    const favSet = new Set(s.favoriteIds);

    // 用途メモ語句で検索ヒット
    const noteHit = filterAndSortLuts(all, {
      category: "all",
      searchQuery: "A社ブランド",
      sortBy: "default",
      onlyFavorites: false,
      favoriteIdSet: favSet,
      recentUsedAt: s.recentUsedAt,
      usageNotes: s.usageNotes,
    });
    expect(noteHit.map((l) => l.id)).toEqual(["kodak-2383"]);

    // お気に入りのみ絞込
    const favOnly = filterAndSortLuts(all, {
      category: "all",
      searchQuery: "",
      sortBy: "default",
      onlyFavorites: true,
      favoriteIdSet: favSet,
      recentUsedAt: s.recentUsedAt,
      usageNotes: s.usageNotes,
    });
    expect(favOnly.map((l) => l.id)).toEqual(["fuji-eterna"]);

    // お気に入り優先
    const favFirst = filterAndSortLuts(all, {
      category: "all",
      searchQuery: "",
      sortBy: "favorite_first",
      onlyFavorites: false,
      favoriteIdSet: favSet,
      recentUsedAt: s.recentUsedAt,
      usageNotes: s.usageNotes,
    });
    expect(favFirst[0].id).toBe("fuji-eterna");

    // 最近使った順
    const recentFirst = filterAndSortLuts(all, {
      category: "all",
      searchQuery: "",
      sortBy: "recent_desc",
      onlyFavorites: false,
      favoriteIdSet: favSet,
      recentUsedAt: s.recentUsedAt,
      usageNotes: s.usageNotes,
    });
    expect(recentFirst[0].id).toBe("teal-orange");
    expect(recentFirst[1].id).toBe("kodak-2383");

    // 名前順
    const nameSorted = filterAndSortLuts(all, {
      category: "all",
      searchQuery: "",
      sortBy: "name_asc",
      onlyFavorites: false,
      favoriteIdSet: favSet,
      recentUsedAt: s.recentUsedAt,
      usageNotes: s.usageNotes,
    });
    expect(nameSorted).toHaveLength(all.length);

    // 破損 JSON 復旧と孤立 ID 除外
    memoryStorage.setItem(LUT_PRESET_STORAGE_KEY, "{broken json");
    lutPresetActions.resetStore(true);
    expect(getLutPresetState().favoriteIds).toEqual([]);
    expect(getLutPresetState().usageNotes).toEqual({});

    const validIds = new Set(builtins.map((b) => b.id));
    expect(pruneOrphanedLutIds(["kodak-2383", "deleted-custom-lut", ""], validIds)).toEqual([
      "kodak-2383",
    ]);
  });

  it("独自LUTの改名・複製・削除と標準6種保護・重複/空名/標準名衝突拒否・Undo/Redo完全復元を検証する", () => {
    const lut1 = makeSampleCustomLut("custom-one", "夕景テスト");
    const lut2 = makeSampleCustomLut("custom-two", "夜景テスト");
    lutPresetActions.registerImportedCustomLut(lut1);
    lutPresetActions.registerImportedCustomLut(lut2);
    lutPresetActions.toggleFavorite(lut1.id);
    lutPresetActions.recordUsed(lut1.id, 987654);
    lutPresetActions.setUsageNote(lut1.id, "重要案件メモ");

    // 標準 6 種はすべて削除・改名保護
    for (const meta of STUDIO_LUT_CATALOG) {
      expect(lutPresetActions.deleteCustomLut(meta.id, getLutPresetState().customLuts).ok).toBe(
        false,
      );
      expect(
        lutPresetActions.renameCustomLut(meta.id, "別名", getLutPresetState().customLuts).ok,
      ).toBe(false);
    }

    // 空名・標準名衝突・重複名衝突ガード
    const merged = getLutPresetState().customLuts;
    expect(checkLutTitleConflict("   ", lut1.id, merged)).toBe("empty");
    expect(checkLutTitleConflict("Kodak 2383 フィルム", lut1.id, merged)).toBe("builtin");
    expect(checkLutTitleConflict("Kodak 2383 Film Print", lut1.id, merged)).toBe("builtin");
    expect(checkLutTitleConflict("夜景テスト", lut1.id, merged)).toBe("duplicate");
    expect(lutPresetActions.renameCustomLut(lut1.id, "  ", merged).ok).toBe(false);
    expect(lutPresetActions.renameCustomLut(lut1.id, "夜景テスト", merged).ok).toBe(false);

    // 改名成功
    const renamed = lutPresetActions.renameCustomLut(lut1.id, "夕景改訂版", merged);
    expect(renamed.ok).toBe(true);
    expect(getLutPresetState().customLuts.find((l) => l.id === lut1.id)?.title).toBe("夕景改訂版");

    // 複製（一意のコピー名）
    const dup = lutPresetActions.duplicateCustomLut(
      getLutPresetState().customLuts.find((l) => l.id === lut1.id) ?? lut1,
      getLutPresetState().customLuts,
    );
    expect(dup.ok).toBe(true);
    expect(dup.lut?.title).toBe("夕景改訂版（コピー）");

    // 削除 → Undo で元 ID・お気に入り・最近使用時刻・用途メモが完全復帰
    const del = lutPresetActions.deleteCustomLut(lut1.id, getLutPresetState().customLuts);
    expect(del.ok).toBe(true);
    expect(getLutPresetState().customLuts.some((l) => l.id === lut1.id)).toBe(false);
    expect(getLutPresetState().favoriteIds).not.toContain(lut1.id);

    expect(lutPresetActions.undo()).toBe(true);
    const restored = getLutPresetState();
    expect(restored.customLuts.some((l) => l.id === lut1.id && l.title === "夕景改訂版")).toBe(
      true,
    );
    expect(restored.favoriteIds).toContain(lut1.id);
    expect(restored.recentUsedAt[lut1.id]).toBe(987654);
    expect(restored.usageNotes[lut1.id]).toBe("重要案件メモ");

    // Redo で再削除、Undo で再復元
    expect(lutPresetActions.redo()).toBe(true);
    expect(getLutPresetState().customLuts.some((l) => l.id === lut1.id)).toBe(false);
    expect(lutPresetActions.undo()).toBe(true);
    expect(getLutPresetState().customLuts.some((l) => l.id === lut1.id)).toBe(true);
  });

  it("コレクションJSON書き出し・重複3モード取込・不正 .cube 要素スキップ・破損JSON防御を検証する", () => {
    const existing = makeSampleCustomLut("custom-sunset", "夕景マスター");
    lutPresetActions.registerImportedCustomLut(existing);
    lutPresetActions.toggleFavorite("kodak-2383");
    lutPresetActions.toggleFavorite(existing.id);
    lutPresetActions.setUsageNote("kodak-2383", "メイン映画トーン");
    lutPresetActions.setUsageNote(existing.id, "夕景専用");

    const exported = exportLutCollectionToJson({
      customLuts: getLutPresetState().customLuts,
      favoriteIds: getLutPresetState().favoriteIds,
      usageNotes: getLutPresetState().usageNotes,
      exportedAtIso: "2026-12-23T00:00:00.000Z",
    });
    expect(exported).not.toContain("custom-sunset");

    // 破損 JSON・空文字・不正スキーマは既存状態を一切壊さない
    expect(
      lutPresetActions.importCollectionPack("{broken", "skip", getLutPresetState().customLuts).ok,
    ).toBe(false);
    expect(
      lutPresetActions.importCollectionPack("   ", "skip", getLutPresetState().customLuts).ok,
    ).toBe(false);
    expect(
      lutPresetActions.importCollectionPack(
        JSON.stringify({ schema: "invalid" }),
        "skip",
        getLutPresetState().customLuts,
      ).ok,
    ).toBe(false);
    expect(getLutPresetState().customLuts).toHaveLength(1);
    expect(getLutPresetState().usageNotes["kodak-2383"]).toBe("メイン映画トーン");

    // 正常 + 不正 .cube（NaN / 行数不一致 / 未知標準ID）混在パック
    const mixedPack = JSON.stringify({
      schema: LUT_COLLECTION_SCHEMA,
      builtins: [
        { id: "unknown-lut", favorite: true, note: "不正ID" },
        { id: "teal-orange", favorite: true, note: "アクション向け" },
      ],
      customLuts: [
        {
          title: "壊れたNaNルック",
          cubeText: "LUT_3D_SIZE 2\n0 0 0\nNaN 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1",
        },
        {
          title: "行数不足ルック",
          cubeText: "LUT_3D_SIZE 2\n0 0 0\n1 1 1",
        },
        {
          title: "夕景マスター",
          description: "更新版",
          note: "上書き後の夕景メモ",
          favorite: true,
          cubeText: SAMPLE_CUBE_ALT_2X2,
        },
      ],
    });

    // skip モード
    const skipRes = lutPresetActions.importCollectionPack(
      mixedPack,
      "skip",
      getLutPresetState().customLuts,
    );
    expect(skipRes.ok).toBe(true);
    expect(skipRes.summary).toEqual({ added: 0, updated: 1, skipped: 1, invalid: 3 });
    expect(getLutPresetState().usageNotes["teal-orange"]).toBe("アクション向け");
    expect(getLutPresetState().usageNotes[existing.id]).toBe("夕景専用");

    // overwrite モード（既存IDを保持して上書き）
    const overwriteRes = lutPresetActions.importCollectionPack(
      mixedPack,
      "overwrite",
      getLutPresetState().customLuts,
    );
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.summary).toEqual({ added: 0, updated: 2, skipped: 0, invalid: 3 });
    expect(getLutPresetState().usageNotes[existing.id]).toBe("上書き後の夕景メモ");
    expect(getLutPresetState().customLuts).toHaveLength(1);

    // duplicate モード（一意のコピー名で新規追加）
    const dupRes = lutPresetActions.importCollectionPack(
      mixedPack,
      "duplicate",
      getLutPresetState().customLuts,
    );
    expect(dupRes.ok).toBe(true);
    expect(dupRes.summary.added).toBe(1);
    expect(getLutPresetState().customLuts.some((l) => l.title === "夕景マスター（コピー）")).toBe(
      true,
    );

    // コレクション取込 Undo
    expect(lutPresetActions.undo()).toBe(true);
    expect(getLutPresetState().customLuts.some((l) => l.title === "夕景マスター（コピー）")).toBe(
      false,
    );
  });

  it("SSR描画で新設コントロール・標準保護表示が出力され、追加部分に固定色クラスが含まれない", () => {
    const html = renderToStaticMarkup(
      createElement(LutBrowserPanel, {
        selectedLutId: "kodak-2383",
        intensity: 0.75,
        bypassed: false,
        onChange: () => {},
      }),
    );

    expect(html).toContain('data-testid="lut-search-input"');
    expect(html).toContain('data-testid="lut-sort-select"');
    expect(html).toContain('data-testid="lut-filter-favorites-btn"');
    expect(html).toContain('data-testid="lut-collection-toggle-btn"');
    expect(html).toContain('data-testid="lut-note-input"');
    expect(html).toContain('data-testid="lut-builtin-protected-badge"');
    expect(html).toContain('data-testid="lut-undo-btn"');
    expect(html).toContain('data-testid="lut-redo-btn"');

    const panelPath = resolve(process.cwd(), "src/features/color/LutBrowserPanel.tsx");
    const source = readFileSync(panelPath, "utf8");
    expect(source.match(HEX_COLOR_CLASS_PATTERN)).toBeNull();
    expect(source.match(TAILWIND_PALETTE_CLASS_PATTERN)).toBeNull();
  });
});
