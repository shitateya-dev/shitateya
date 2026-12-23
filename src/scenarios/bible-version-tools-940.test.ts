import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BibleVersionPanel } from "../features/bible/BibleVersionPanel";
import {
  createEmptyBibleVersionDocument,
  createEntryRevision,
  ensureBaselineRevision,
  registerEpisodeAdoption,
} from "../features/bible/bibleVersionEngine";
import {
  BIBLE_VERSION_HISTORY_LIMIT,
  BIBLE_VERSION_PACK_SCHEMA,
  CSV_UTF8_BOM,
  createEmptyBibleVersionUndoStack,
  escapeCsvCell,
  exportBibleVersionCsv,
  exportBibleVersionJson,
  exportBibleVersionMarkdown,
  filterBibleRevisions,
  filterBibleVersionEntries,
  importBibleVersionPack,
  pushBibleVersionUndo,
  redoBibleVersion,
  sanitizeBibleText,
  undoBibleVersion,
} from "../features/bible/bibleVersionExport";
import type { WorldBibleContext, WorldBibleEntry } from "../features/bible/worldBibleEngine";

const TEST_CONTEXT: WorldBibleContext = {
  projectId: "proj_secret_940",
  projectTitle: "設定検証作品",
  seriesId: "series_secret_940",
  seriesTitle: "検証シリーズ",
  episodeId: "ep_01",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

function makeEntry(id: string, title: string): WorldBibleEntry {
  return {
    entryId: id,
    kind: "costume",
    title,
    disambiguationTag: "標準",
    scope: "series",
    seriesId: "series_secret_940",
    sharedScopeId: null,
    projectId: "proj_secret_940",
    summary: "主人公の紺色ジャケット規定 /Users/artist/ref/jacket.png",
    rules: ["=SUM(1,2) ボタンは金色", "襟は紺色"],
    details: "第1話・第2話の基準資料 C:\\work\\secret\\costume.psd",
    linkedSamples: [
      {
        assetId: "asset_secret_001",
        roleLabel: "正面見本",
        capturedTitle: "標準立絵 正面",
        capturedKind: "image",
        note: "初版見本 /home/dev/private/front.png",
        linkedAtIso: "2026-12-23T00:00:00Z",
      },
    ],
    createdAtIso: "2026-12-23T00:00:00Z",
    updatedAtIso: "2026-12-23T00:00:00Z",
  };
}

describe("Issue #940: 設定資料・版管理の絞り込み・専用履歴・3形式版台帳共有シナリオ", () => {
  it("シナリオ 1: 資料と版スタックを語句検索・4状態絞り込みでき、UIトークン衛生を維持する", () => {
    const entryA = makeEntry("wb_costume_a", "主人公の衣装");
    const entryB = makeEntry("wb_prop_b", "王家の紋章");
    let doc = ensureBaselineRevision(createEmptyBibleVersionDocument(), entryA).document;
    doc = ensureBaselineRevision(doc, entryB).document;
    const rev1A = doc.revisionsByEntry[entryA.entryId][0];
    doc = createEntryRevision(doc, entryA, {
      changeReason: "第2話夏服へ改訂",
      snapshotPatch: { summary: "半袖仕様" },
    }).document;
    doc = registerEpisodeAdoption(doc, {
      entryId: entryA.entryId,
      scopeKind: "episode",
      scopeId: "ep_01",
      scopeTitle: "第1話",
      adoptedVersionId: rev1A.versionId,
      pinned: true,
      approved: true,
    }).document;

    expect(
      filterBibleVersionEntries([entryA, entryB], doc, { query: "", status: "all" }),
    ).toHaveLength(2);
    expect(
      filterBibleVersionEntries([entryA, entryB], doc, { query: "", status: "adopted" }),
    ).toHaveLength(1);
    expect(
      filterBibleVersionEntries([entryA, entryB], doc, { query: "", status: "unadopted" }),
    ).toHaveLength(1);
    expect(
      filterBibleVersionEntries([entryA, entryB], doc, { query: "夏服", status: "protected" }),
    ).toHaveLength(1);

    const revsA = doc.revisionsByEntry[entryA.entryId];
    expect(
      filterBibleRevisions(revsA, doc.adoptions, doc, entryA.entryId, {
        query: "",
        status: "adopted",
      }),
    ).toHaveLength(1);
    expect(
      filterBibleRevisions(revsA, doc.adoptions, doc, entryA.entryId, {
        query: "夏服",
        status: "unadopted",
      }),
    ).toHaveLength(1);

    const html = renderToStaticMarkup(
      createElement(BibleVersionPanel, {
        context: TEST_CONTEXT,
        entries: [entryA, entryB],
        selectedEntry: entryA,
        libraryEntries: [],
        resolveAssetThumbUrl: () => "",
        onSelectEntry: () => {},
      }),
    );
    expect(html).toContain('data-testid="bible-version-filter-bar"');
    expect(html).toContain('data-testid="bible-version-undo-btn"');
    expect(html).toContain('data-testid="bible-version-redo-btn"');
    expect(html).toContain('data-testid="bible-version-share-toggle-btn"');

    const src = fs.readFileSync(
      path.resolve(__dirname, "../features/bible/BibleVersionPanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
  });

  it("シナリオ 2: 専用 Undo/Redo（上限 50 段）が承認固定保護を損なわずに前後往復できる", () => {
    const entry = makeEntry("wb_costume_u", "衣装テスト");
    let doc = ensureBaselineRevision(createEmptyBibleVersionDocument(), entry).document;
    let stack = createEmptyBibleVersionUndoStack();

    for (let i = 0; i < BIBLE_VERSION_HISTORY_LIMIT + 6; i += 1) {
      const next = createEntryRevision(doc, entry, {
        changeReason: `改訂 ${i + 2}`,
      }).document;
      stack = pushBibleVersionUndo(stack, doc, `改訂 ${i + 2}`);
      doc = next;
    }
    expect(stack.past.length).toBe(BIBLE_VERSION_HISTORY_LIMIT);

    const countBefore = doc.revisionsByEntry[entry.entryId].length;
    const undone = undoBibleVersion(stack, doc);
    expect(undone).not.toBeNull();
    expect(undone?.nextDoc.revisionsByEntry[entry.entryId].length).toBe(countBefore - 1);

    const redone = undone ? redoBibleVersion(undone.nextStack, undone.nextDoc) : null;
    expect(redone).not.toBeNull();
    expect(redone?.nextDoc.revisionsByEntry[entry.entryId].length).toBe(countBefore);
  });

  it("シナリオ 3: 3形式書き出しに内部ID・絶対パスが非露出かつCSV数式防御が効き、JSON取込が重複3方針・承認固定保護・破損防御を満たす", () => {
    const entry = makeEntry("wb_costume_e", "主人公の衣装");
    let doc = ensureBaselineRevision(createEmptyBibleVersionDocument(), entry).document;
    const v1 = doc.revisionsByEntry[entry.entryId][0];
    doc = registerEpisodeAdoption(doc, {
      entryId: entry.entryId,
      scopeKind: "episode",
      scopeId: "ep_01",
      scopeTitle: "第1話",
      adoptedVersionId: v1.versionId,
      pinned: true,
      approved: true,
      adoptedReason: "公開承認済み",
    }).document;

    expect(sanitizeBibleText("資料 /Users/artist/ref/a.png\u0007メモ")).toBe("資料 a.pngメモ");
    expect(escapeCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");

    const md = exportBibleVersionMarkdown({ entry, doc });
    const csv = exportBibleVersionCsv({ entry, doc });
    const json = exportBibleVersionJson({ entry, doc });

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv).toContain("第1話");
    expect(json).toContain(BIBLE_VERSION_PACK_SCHEMA);

    const leakPattern =
      /versionId|entryId|recordId|scopeId|projectId|seriesId|episodeId|assetId|rev_|hist_|wb_|::|\/Users\/|\/home\/|C:\\|file:\/\//;
    expect(md).not.toMatch(leakPattern);
    expect(csv).not.toMatch(leakPattern);
    expect(json).not.toMatch(leakPattern);

    // JSON インポート: 重複 3 方針 + 承認固定保護 + 破損防御
    const pack = JSON.stringify({
      schema: BIBLE_VERSION_PACK_SCHEMA,
      revisions: [
        { changeReason: "共有夏服改訂\u0007", title: "夏服", summary: "涼しい素材" },
        { changeReason: v1.changeReason, title: "上書きテスト", summary: "テスト" },
      ],
      adoptions: [
        { scopeKind: "episode", scopeTitle: "第1話", pinned: false, reason: "解除試行" },
        { scopeKind: "episode", scopeTitle: "第3話", pinned: false, reason: "新規採用" },
      ],
    });

    const skipped = importBibleVersionPack(doc, entry, pack, "skip");
    expect(skipped.ok).toBe(true);
    expect(skipped.skippedCount).toBe(2);

    const overwritten = importBibleVersionPack(doc, entry, pack, "overwrite");
    expect(overwritten.ok).toBe(true);
    // 第1話は承認固定保護されているため解除・上書きされない
    const ep1After = overwritten.nextDoc.adoptions.find((a) => a.scopeTitle === "第1話");
    expect(ep1After?.pinned).toBe(true);
    expect(ep1After?.adoptedReason).toBe("公開承認済み");

    const renamed = importBibleVersionPack(doc, entry, pack, "rename");
    expect(renamed.ok).toBe(true);
    expect(renamed.nextDoc.adoptions.some((a) => a.scopeTitle === "第1話 (2)")).toBe(true);

    expect(importBibleVersionPack(doc, entry, "{broken", "skip").ok).toBe(false);
    expect(
      importBibleVersionPack(
        doc,
        entry,
        JSON.stringify({ schema: "bad.v1", revisions: [] }),
        "skip",
      ).ok,
    ).toBe(false);
  });
});
