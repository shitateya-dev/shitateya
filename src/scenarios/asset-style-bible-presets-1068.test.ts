import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { AssetStyleBiblePanel } from "../features/library/AssetStyleBiblePanel";
import { createSeedLibraryEntries } from "../features/library/assetLibraryClient";
import {
  BUILTIN_STYLE_BIBLE_TEMPLATES,
  countStyleBibleParamDiffs,
  createStyleBibleHistory,
  createStyleBibleTemplate,
  deleteStyleBibleTemplate,
  filterAndSortStyleBibleTemplates,
  findStyleBibleSensitiveLeaks,
  formatStyleBibleCsv,
  formatStyleBibleJsonPack,
  formatStyleBibleMarkdown,
  importStyleBibleJsonPack,
  loadCustomStyleBibleTemplates,
  loadFavoriteStyleBibleIds,
  MAX_STYLE_BIBLE_HISTORY,
  pushStyleBibleHistory,
  redoStyleBibleHistory,
  STYLE_BIBLE_FAVORITES_STORAGE_KEY,
  STYLE_BIBLE_PACK_FORMAT,
  STYLE_BIBLE_TEMPLATES_STORAGE_KEY,
  saveCustomStyleBibleTemplates,
  saveFavoriteStyleBibleIds,
  toggleFavoriteStyleBibleId,
  undoStyleBibleHistory,
} from "../features/library/assetStyleBiblePresetStore";

const memoryStorage = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return memoryStorage.size;
  },
  clear() {
    memoryStorage.clear();
  },
  getItem(key: string) {
    return memoryStorage.get(key) ?? null;
  },
  key(index: number) {
    return [...memoryStorage.keys()][index] ?? null;
  },
  removeItem(key: string) {
    memoryStorage.delete(key);
  },
  setItem(key: string, value: string) {
    memoryStorage.set(key, value);
  },
};

function withMockWindow(fn: () => void): void {
  const prev = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: mockLocalStorage },
  });
  try {
    fn();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", { configurable: true, value: prev });
    }
  }
}

describe("Issue #1068: 統一スタイルバイブル 内部ID非露出・可読サイズ改善・ひな形・履歴・2案比較・3形式共有", () => {
  beforeEach(() => {
    memoryStorage.clear();
  });

  it("S1: 独自ひな形の保存・メモ・★先頭固定・検索・永続化復旧・削除・既定4種保護", () => {
    withMockWindow(() => {
      expect(BUILTIN_STYLE_BIBLE_TEMPLATES).toHaveLength(4);

      expect(
        createStyleBibleTemplate([], {
          name: "   ",
          params: { format: "standard", targetTheme: "テスト" },
        }).ok,
      ).toBe(false);
      expect(
        createStyleBibleTemplate([], {
          name: BUILTIN_STYLE_BIBLE_TEMPLATES[0].name,
          params: { format: "standard", targetTheme: "テスト" },
        }).ok,
      ).toBe(false);

      const t1 = createStyleBibleTemplate([], {
        name: "春キャンペーン用",
        memo: "パステル調と明るい自然光",
        params: { format: "standard", targetTheme: "春の自然光・爽やかな色調" },
      });
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;

      const t2 = createStyleBibleTemplate(t1.templates, {
        name: "夜間外注コンパクト",
        memo: "要点のみ渡す簡潔ブリーフ",
        params: { format: "compact", targetTheme: "ネオンと濡れた路面" },
      });
      expect(t2.ok).toBe(true);
      if (!t2.ok) return;

      saveCustomStyleBibleTemplates(t2.templates);
      const favs = toggleFavoriteStyleBibleId([], t1.template.id);
      saveFavoriteStyleBibleIds(favs);

      expect(
        createStyleBibleTemplate(t2.templates, {
          name: "春キャンペーン用",
          params: { format: "standard", targetTheme: "重複" },
        }).ok,
      ).toBe(false);

      const loaded = loadCustomStyleBibleTemplates();
      const loadedFavs = loadFavoriteStyleBibleIds();
      expect(loaded).toHaveLength(2);
      expect(filterAndSortStyleBibleTemplates(loaded, loadedFavs, "").items[0].id).toBe(
        t1.template.id,
      );

      const hit = filterAndSortStyleBibleTemplates(loaded, loadedFavs, "夜間外注");
      expect(hit.items).toHaveLength(1);
      expect(hit.items[0].name).toBe("夜間外注コンパクト");

      const empty = filterAndSortStyleBibleTemplates(loaded, loadedFavs, "該当なしxyz");
      expect(empty.items).toHaveLength(0);
      expect(empty.totalCount).toBe(6);

      for (const b of BUILTIN_STYLE_BIBLE_TEMPLATES) {
        expect(deleteStyleBibleTemplate(loaded, b.id).ok).toBe(false);
      }
      const del = deleteStyleBibleTemplate(loaded, t2.template.id);
      expect(del.ok).toBe(true);
      if (del.ok) expect(del.templates).toHaveLength(1);

      mockLocalStorage.setItem(STYLE_BIBLE_TEMPLATES_STORAGE_KEY, "{broken");
      mockLocalStorage.setItem(STYLE_BIBLE_FAVORITES_STORAGE_KEY, "bad");
      expect(loadCustomStyleBibleTemplates()).toEqual([]);
      expect(loadFavoriteStyleBibleIds()).toEqual([]);
    });
  });

  it("S2: 専用 Undo/Redo（最大50ステップ・無変更除外・Redoクリア）と2案A/B差分件数", () => {
    let hist = createStyleBibleHistory({ format: "standard", targetTheme: "初期" });
    expect(undoStyleBibleHistory(hist)).toBe(hist);
    expect(redoStyleBibleHistory(hist)).toBe(hist);
    hist = pushStyleBibleHistory(hist, { format: "standard", targetTheme: "初期" });
    expect(hist.past).toHaveLength(0);

    for (let i = 1; i <= 55; i += 1) {
      hist = pushStyleBibleHistory(hist, {
        format: i % 2 === 0 ? "compact" : "standard",
        targetTheme: `案${i}`,
      });
    }
    expect(hist.past.length).toBeLessThanOrEqual(MAX_STYLE_BIBLE_HISTORY);

    const head = hist.present;
    hist = undoStyleBibleHistory(hist);
    expect(hist.future).toHaveLength(1);
    const undone = hist.present;
    hist = redoStyleBibleHistory(hist);
    expect(hist.present).toEqual(head);
    hist = undoStyleBibleHistory(hist);
    hist = pushStyleBibleHistory(hist, { ...undone, targetTheme: "分岐後" });
    expect(hist.future).toHaveLength(0);

    const a = { format: "standard" as const, targetTheme: "春" };
    const b = { format: "compact" as const, targetTheme: "冬" };
    expect(countStyleBibleParamDiffs(a, a)).toBe(0);
    expect(countStyleBibleParamDiffs(a, b)).toBe(2);
    expect(countStyleBibleParamDiffs(null, b)).toBe(0);
  });

  it("S3: 3形式書出（MD / BOM+数式防御CSV / 0件防御JSON）・リークゼロ・重複3方針とサニタイズ", () => {
    expect(formatStyleBibleJsonPack([]).ok).toBe(false);

    const created = createStyleBibleTemplate([], {
      name: "=SUM(1,2)春案",
      memo: "@cmd|test",
      params: { format: "standard", targetTheme: "自然光ポートレート" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const payload = {
      format: "standard" as const,
      targetTheme: "wb_seed_secret /home/tester/ref.png",
      referenceTitles: ["見本A (asset_123)"],
      citationTitles: ["主人公設定 (wb_seed_hero)"],
      generatedMarkdown: "本文 wb_seed_char_01 /Users/alice/test.png",
      customTemplates: created.templates,
    };

    const md = formatStyleBibleMarkdown(payload);
    expect(md).toContain("統一スタイルバイブル 仕様書");
    expect(findStyleBibleSensitiveLeaks(md)).toEqual([]);

    const csv = formatStyleBibleCsv(payload);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,2)春案"');
    expect(csv).toContain('"\'@cmd|test"');
    expect(findStyleBibleSensitiveLeaks(csv)).toEqual([]);

    const jsonRes = formatStyleBibleJsonPack(created.templates, [created.template.id]);
    expect(jsonRes.ok).toBe(true);
    if (!jsonRes.ok) return;
    expect(findStyleBibleSensitiveLeaks(jsonRes.text)).toEqual([]);

    expect(importStyleBibleJsonPack("{bad", created.templates, [], "skip").ok).toBe(false);
    expect(
      importStyleBibleJsonPack(JSON.stringify({ format: "unknown", templates: [] }), [], [], "skip")
        .ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      format: STYLE_BIBLE_PACK_FORMAT,
      version: 1,
      templates: [
        {
          name: "=SUM(1,2)春案",
          memo: "更新メモ\u0000\u0007",
          format: "invalid_fmt",
          targetTheme: "新テーマ\u0000",
          favorite: true,
        },
        {
          name: BUILTIN_STYLE_BIBLE_TEMPLATES[0].name,
          memo: "既定保護テスト",
          format: "compact",
          targetTheme: "上書き試行",
        },
      ],
    });

    const skipRes = importStyleBibleJsonPack(incoming, created.templates, [], "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.builtinProtectedCount).toBe(1);
    expect(skipRes.sanitizedCount).toBeGreaterThanOrEqual(3);

    const overwriteRes = importStyleBibleJsonPack(incoming, created.templates, [], "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    const updated = overwriteRes.templates.find((t) => t.name === "=SUM(1,2)春案");
    expect(updated?.params.format).toBe("standard");
    expect(updated?.params.targetTheme).toBe("新テーマ");
    expect(updated?.memo).toBe("更新メモ");

    const renameRes = importStyleBibleJsonPack(incoming, created.templates, [], "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.templates).toHaveLength(2);
  });

  it("S4: 生wb_seed_ID非露出・10px以上・裸hover撤去・text-muted撤去・閉時の重複時0件・SSR安全", () => {
    const seeds = createSeedLibraryEntries();
    const prevWindow = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;
    let html = "";
    try {
      html = renderToStaticMarkup(
        createElement(AssetStyleBiblePanel, {
          pickedEntries: [seeds[0], seeds[1]],
          candidateEntries: seeds,
          worldBibleCitations: [
            {
              entryId: "wb_seed_hero_01",
              kindLabelJa: "人物",
              title: "主人公アオイ",
              scopeLabelJa: "共通",
              summary: "制服姿の主人公設定",
              rules: ["明るい自然光"],
            },
          ],
          targetTheme: "テストテーマ",
          format: "standard",
          copied: false,
          resolveThumbSrc: () => "data:image/svg+xml,<svg/>",
          onThumbError: () => undefined,
          onChangeTargetTheme: () => undefined,
          onChangeFormat: () => undefined,
          onRemoveReference: () => undefined,
          onCopyBible: () => undefined,
          onQuickPickTopThree: () => undefined,
          onOpenBibleEntry: () => undefined,
        }),
      );
    } finally {
      if (prevWindow !== undefined) {
        Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
      }
    }

    // 出典となる設定資料一覧（ボタン行）に生内部 ID テキストが露出していないこと（data-testid 属性値のみ許容）
    const citeSection =
      html.match(
        /<div[^>]*data-testid="asset-library-bible-world-citations"[\s\S]*?<\/div>\s*<\/div>/,
      )?.[0] ?? "";
    const citeTextOnly = citeSection.replace(/<[^>]+>/g, " ");
    expect(citeTextOnly).toContain("主人公アオイ");
    expect(citeTextOnly).not.toContain("wb_seed_hero_01");
    expect(html).toContain('data-testid="asset-library-bible-cite-wb_seed_hero_01"');
    expect(html).not.toContain("重複時");

    const src = readFileSync(
      resolve(process.cwd(), "src/features/library/AssetStyleBiblePanel.tsx"),
      "utf-8",
    );
    expect(src).not.toMatch(/text-\[(?:[0-9]|8\.5|9\.5)px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toContain("--tone-red-");
    expect(src).toContain("--btn-danger-bg");
    expect(src).toContain("--btn-danger-border");
    expect(src).toContain("--btn-danger-fg");
  });
});
