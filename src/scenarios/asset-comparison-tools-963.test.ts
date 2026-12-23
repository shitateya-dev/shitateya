import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssetComparisonPanel } from "../features/library/AssetComparisonPanel";
import {
  ASSET_COMP_HISTORY_LIMIT,
  ASSET_COMP_MEMOS_STORAGE_KEY,
  ASSET_COMP_SHARE_SCHEMA,
  addComparisonMemo,
  type ComparisonStorageLike,
  createEmptyComparisonHistory,
  deleteComparisonMemo,
  detectAssetComparisonLeak,
  exportAssetComparisonCsv,
  exportAssetComparisonJson,
  exportAssetComparisonMarkdown,
  filterAndSortComparisonMemos,
  importAssetComparisonJson,
  loadComparisonMemos,
  pushComparisonHistory,
  redoComparisonHistory,
  saveComparisonMemos,
  toggleComparisonMemoFavorite,
  undoComparisonHistory,
} from "../features/library/assetComparisonExport";
import type { AssetLibraryEntryDto_Serialize } from "../generated/bindings";

function createMemoryStorage(): ComparisonStorageLike & {
  setRaw(key: string, value: string): void;
} {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    setRaw: (key, value) => {
      map.set(key, value);
    },
  };
}

function makeSampleEntry(
  id: string,
  title: string,
  rating: number,
  tags: string[],
  filename: string,
): AssetLibraryEntryDto_Serialize {
  return {
    id,
    kind: "image",
    title,
    originalFilename: filename,
    mimeType: "image/png",
    fileSizeBytes: 120_000,
    width: 1920,
    height: 1080,
    durationMs: null,
    recipe: {
      prompt: "soft studio lighting",
      negativePrompt: null,
      model: null,
      seed: null,
      scriptCode: null,
      scriptLanguage: null,
      rating,
      tags,
      styleSummary: "落ち着いたシネマ調",
      qualityNotes: "輪郭の破綻なし",
      parameters: {},
    },
    bounds: null,
    usedInProjects: [],
    geometry: null,
    favorite: false,
    usageCount: 2,
    createdAt: "2026-12-23T00:00:00Z",
    updatedAt: "2026-12-23T01:00:00Z",
  } as unknown as AssetLibraryEntryDto_Serialize;
}

describe("Issue #963: 共有素材 2 件比較パネル（視認性統一・比較控え・専用履歴・3 形式共有）", () => {
  const left = makeSampleEntry("entry_left_1", "候補背景A", 4, ["夜景", "青系"], "bg_a.png");
  const right = makeSampleEntry("entry_right_2", "候補背景B", 5, ["夜景", "暖色"], "bg_b.png");

  it("S1: text-[<10px]・disabled:opacity-<100・裸 hover:brightness・固定色がゼロで新 UI が描画される", () => {
    const src = readFileSync(resolve("src/features/library/AssetComparisonPanel.tsx"), "utf8");
    expect(src).not.toMatch(/\btext-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/\bdisabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/(?<![a-z]:)hover:brightness-\d+/);
    expect(src).not.toMatch(/(?<![a-z]:)hover:opacity-\d+/);
    expect(src).not.toMatch(
      /\b(border|bg|text)-(emerald|sky|slate|zinc|gray|amber|rose|red|blue|green)-\d+/,
    );
    expect(src).toContain("enabled:hover:brightness-110");
    expect(src).toContain("disabled:opacity-100");

    const html = renderToStaticMarkup(
      createElement(AssetComparisonPanel, {
        pickedEntries: [left, right],
        candidateEntries: [left, right],
        mutating: false,
        projectName: "検証案件",
        resolveThumbSrc: () => "data:image/png;base64,AAA=",
        onThumbError: () => {},
        onImportEntry: () => {},
        onOpenDetail: () => {},
        onSwapPair: () => {},
        onOpenStyleBible: () => {},
        onQuickPickTopTwo: () => {},
      }),
    );
    expect(html).toContain('data-testid="asset-compare-undo-btn"');
    expect(html).toContain('data-testid="asset-compare-redo-btn"');
    expect(html).toContain('data-testid="asset-compare-memo-toggle-btn"');
    expect(html).toContain('data-testid="asset-compare-share-toggle-btn"');
    expect(html).not.toContain("text-[9.5px]");
    expect(html).not.toContain("disabled:opacity-45");
  });

  it("S2: 比較控えの保存・重複/空拒否・★先頭固定・語句検索・0 件表示・永続化・破損復旧・削除", () => {
    const storage = createMemoryStorage();
    let memos = loadComparisonMemos(storage);

    // 負の検証: 空タイトル拒否
    expect(
      addComparisonMemo(memos, {
        title: "  \u0007 ",
        leftTitle: left.title,
        rightTitle: right.title,
        leftFilename: left.originalFilename,
        rightFilename: right.originalFilename,
        verdict: "adopt_b",
        note: "x",
      }).reason,
    ).toBe("empty_title");

    // 正常追加 2 件
    const a1 = addComparisonMemo(memos, {
      title: "夜景比較 1",
      leftTitle: left.title,
      rightTitle: right.title,
      leftFilename: left.originalFilename,
      rightFilename: right.originalFilename,
      verdict: "hold",
      note: "色味を後で確認",
    });
    expect(a1.ok).toBe(true);
    memos = a1.memos;

    // 重複拒否
    expect(
      addComparisonMemo(memos, {
        title: "  夜景比較 1 ",
        leftTitle: left.title,
        rightTitle: right.title,
        leftFilename: left.originalFilename,
        rightFilename: right.originalFilename,
        verdict: "adopt_a",
        note: "",
      }).reason,
    ).toBe("duplicate_title");

    const a2 = addComparisonMemo(memos, {
      title: "本編採用案",
      leftTitle: left.title,
      rightTitle: right.title,
      leftFilename: left.originalFilename,
      rightFilename: right.originalFilename,
      verdict: "adopt_b",
      note: "暖色で視認性が高い",
    });
    memos = a2.memos;
    const targetId = a1.memo?.id ?? "";

    // ★お気に入り先頭固定
    memos = toggleComparisonMemoFavorite(memos, targetId);
    expect(filterAndSortComparisonMemos(memos)[0].id).toBe(targetId);

    // 語句検索（採否ラベル・メモ対象）＆ 0 件保護
    expect(filterAndSortComparisonMemos(memos, "暖色").map((m) => m.title)).toEqual(["本編採用案"]);
    expect(filterAndSortComparisonMemos(memos, "候補 B 採用").map((m) => m.title)).toEqual([
      "本編採用案",
    ]);
    expect(filterAndSortComparisonMemos(memos, "一致しない語句")).toHaveLength(0);

    // 永続化・復元・削除
    saveComparisonMemos(memos, storage);
    expect(loadComparisonMemos(storage)).toHaveLength(2);
    memos = deleteComparisonMemo(memos, targetId);
    expect(memos).toHaveLength(1);

    // 破損 JSON 復旧
    storage.setRaw(ASSET_COMP_MEMOS_STORAGE_KEY, "{broken!!");
    expect(loadComparisonMemos(storage)).toEqual([]);
  });

  it("S3: 専用 Undo/Redo が最大 50 段で往復し、空履歴では null を返す", () => {
    const s0 = {
      draft: { title: "", verdict: "hold" as const, note: "" },
      memos: [],
      swapCount: 0,
    };
    const s1 = {
      draft: { title: "比較控え", verdict: "adopt_b" as const, note: "採用" },
      memos: [],
      swapCount: 1,
    };
    let stack = createEmptyComparisonHistory();
    expect(undoComparisonHistory(stack, s0).snapshot).toBeNull();
    expect(redoComparisonHistory(stack, s0).snapshot).toBeNull();

    stack = pushComparisonHistory(stack, s0);
    const u = undoComparisonHistory(stack, s1);
    expect(u.snapshot).toEqual(s0);
    const r = redoComparisonHistory(u.stack, s0);
    expect(r.snapshot).toEqual(s1);

    let capped = createEmptyComparisonHistory();
    for (let i = 0; i < ASSET_COMP_HISTORY_LIMIT + 10; i += 1) {
      capped = pushComparisonHistory(capped, { ...s0, swapCount: i });
    }
    expect(capped.past).toHaveLength(ASSET_COMP_HISTORY_LIMIT);
  });

  it("S4: 3 形式共有（MD/CSV BOM＋数式防御/JSON）・重複 3 方針・破損防御・内部 ID/絶対パス非露出", () => {
    const evilDraft = {
      title: '=HYPERLINK("http://evil","x")',
      verdict: "adopt_b" as const,
      note: "+CMD('calc') /Users/secret/img.png",
    };
    const memos = addComparisonMemo([], {
      title: "@DANGER",
      leftTitle: left.title,
      rightTitle: right.title,
      leftFilename: left.originalFilename,
      rightFilename: right.originalFilename,
      verdict: "adopt_a",
      note: "file:///home/user/test.png",
      favorite: true,
    }).memos;

    const md = exportAssetComparisonMarkdown(left, right, evilDraft, memos);
    expect(md).toContain("# 共有素材 2 件比較・控えレポート");
    expect(detectAssetComparisonLeak(md)).toEqual([]);

    const csv = exportAssetComparisonCsv(left, right, evilDraft, memos);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'@DANGER");
    expect(detectAssetComparisonLeak(csv)).toEqual([]);

    const json = exportAssetComparisonJson(left, right, evilDraft, memos, {
      nowIso: "2026-12-23T09:00:00.000Z",
    });
    expect(detectAssetComparisonLeak(json)).toEqual([]);
    const parsed = JSON.parse(json) as { schema: string; memos: Record<string, unknown>[] };
    expect(parsed.schema).toBe(ASSET_COMP_SHARE_SCHEMA);
    expect(parsed.memos[0].id).toBeUndefined();

    // 破損 JSON / スキーマ違い
    expect(importAssetComparisonJson(memos, "", "skip").ok).toBe(false);
    expect(importAssetComparisonJson(memos, "{broken", "skip").ok).toBe(false);
    expect(importAssetComparisonJson(memos, '{"memos":[]}', "skip").ok).toBe(false);

    // 重複 3 方針 + 列挙/文字サニタイズ
    const incoming = JSON.stringify({
      schema: ASSET_COMP_SHARE_SCHEMA,
      version: 1,
      memos: [
        {
          title: "@DANGER",
          leftTitle: "A",
          rightTitle: "B",
          verdict: "invalid_verdict",
          note: "上書き版\u0007 /home/secret/x.png",
          favorite: false,
        },
        {
          title: "新規比較控え",
          leftTitle: "X",
          rightTitle: "Y",
          verdict: "revisit",
          note: "再確認",
        },
      ],
    });

    const skipRes = importAssetComparisonJson(memos, incoming, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.addedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(1);

    const owRes = importAssetComparisonJson(memos, incoming, "overwrite");
    expect(owRes.ok).toBe(true);
    expect(owRes.overwrittenCount).toBe(1);
    expect(owRes.addedCount).toBe(1);
    const updated = owRes.memos.find((m) => m.title === "@DANGER");
    expect(updated?.verdict).toBe("hold");
    expect(updated?.note).not.toContain("/home/");

    const renameRes = importAssetComparisonJson(memos, incoming, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.addedCount).toBe(1);
    expect(renameRes.memos.some((m) => m.title === "@DANGER (2)")).toBe(true);
  });
});
