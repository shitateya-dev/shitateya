import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { SourceMonitorPanel } from "../features/timeline/SourceMonitorPanel";
import {
  CSV_UTF8_BOM,
  deleteSourceBookmark,
  escapeCsvCell,
  exportSourceMonitorLogCsv,
  exportSourceMonitorLogJson,
  exportSourceMonitorLogMarkdown,
  filterSourceBookmarks,
  importSourceMonitorLogPack,
  loadSourceBookmarks,
  pushAssetHistory,
  redoAssetHistory,
  SOURCE_MONITOR_HISTORY_LIMIT,
  SOURCE_MONITOR_LOG_PACK_SCHEMA,
  SOURCE_MONITOR_LOG_PACK_VERSION,
  SOURCE_MONITOR_LOG_STORAGE_KEY,
  type SourceMonitorHistoryEntry,
  saveSourceBookmarks,
  toggleFavoriteSourceBookmark,
  undoAssetHistory,
  upsertSourceBookmark,
} from "../features/timeline/sourceMonitorLogStore";

afterEach(() => {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(SOURCE_MONITOR_LOG_STORAGE_KEY);
  }
});

describe("ソースモニターの IN/OUT ブックマーク・専用履歴・3 形式共有と明暗連動配色 (Issue #903)", () => {
  it("シナリオ 1: 固定 cyan/amber・amber shadow 解消、シークバー連動、極小文字/減衰/裸ホバーゼロ", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const src = fs.readFileSync(
      path.join(repoRoot, "src/features/timeline/SourceMonitorPanel.tsx"),
      "utf8",
    );

    expect(src).not.toMatch(/\b(?:ring|border|bg|text)-(?:cyan|amber)-\d+/);
    expect(src).not.toContain("rgba(252,211,77");
    expect(src).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src.match(/(?<!enabled:)hover:brightness-[^\s"'`]+/g) ?? []).toEqual([]);
    expect(src).toContain("bg-[var(--bg-panel)]");
    expect(src).toContain("bg-[var(--tone-amber-fg)]");
    expect(src).toContain("bg-[var(--tone-amber-border)]");

    // 単一「重複時の扱い」ラベル
    expect(src.match(/重複時の扱い/g) ?? []).toHaveLength(1);

    // 常時暗ステージ内にテーマ連動 --text-* を含まない
    const audioMatch = src.match(
      /data-testid="source-monitor-audio-stage"[\s\S]*?<\/div>\s*<\/div>/,
    );
    expect(audioMatch).not.toBeNull();
    expect(audioMatch?.[0]).not.toMatch(/text-\[var\(--text-(?:primary|secondary|muted)\)\]/);
  });

  it("シナリオ 2: 名前・メモ付き IN/OUT ブックマークの保存・★先頭固定・検索・削除・破損復旧", () => {
    const r1 = upsertSourceBookmark([], {
      name: "冒頭フック",
      note: "笑顔アップ",
      inMs: 1200,
      outMs: 3600,
      durationMs: 10000,
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const r2 = upsertSourceBookmark(r1.bookmarks, {
      name: "ラスト決め",
      note: "決め台詞あり",
      inMs: 6500,
      outMs: 8800,
      durationMs: 10000,
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    const fav = toggleFavoriteSourceBookmark(r2.bookmarks, "ラスト決め");
    expect(fav[0]?.name).toBe("ラスト決め");
    expect(fav[0]?.favorite).toBe(true);
    expect(filterSourceBookmarks(fav, "台詞").map((b) => b.name)).toEqual(["ラスト決め"]);

    const del = deleteSourceBookmark(fav, "冒頭フック");
    expect(del.deleted).toBe(true);
    expect(del.bookmarks.map((b) => b.name)).toEqual(["ラスト決め"]);

    if (typeof window !== "undefined") {
      saveSourceBookmarks("asset_keep_1", del.bookmarks);
      expect(loadSourceBookmarks("asset_keep_1")).toHaveLength(1);
      expect(loadSourceBookmarks("asset_other_2")).toEqual([]);
      window.localStorage.setItem(SOURCE_MONITOR_LOG_STORAGE_KEY, "{broken_json");
      expect(loadSourceBookmarks("asset_keep_1")).toEqual([]);
    }
  });

  it("シナリオ 3: 素材ごとに分離された専用 Undo/Redo（最大 50 段階）", () => {
    expect(SOURCE_MONITOR_HISTORY_LIMIT).toBe(50);
    const map = new Map<string, SourceMonitorHistoryEntry>();

    // 素材 A に 55 回履歴を積み上限 50 を確認
    for (let i = 0; i < 55; i += 1) {
      pushAssetHistory(map, "asset_a", { inMs: i * 100, outMs: i * 100 + 500, bookmarks: [] });
    }
    expect(map.get("asset_a")?.past).toHaveLength(50);

    // 素材 B とは完全に独立
    pushAssetHistory(map, "asset_b", { inMs: 1000, outMs: 3000, bookmarks: [] });
    const undoB = undoAssetHistory(map, "asset_b", { inMs: 2000, outMs: 4000, bookmarks: [] });
    expect(undoB.restored?.inMs).toBe(1000);
    expect(undoB.counts).toEqual({ past: 0, future: 1 });
    expect(map.get("asset_a")?.past).toHaveLength(50);

    const redoB = redoAssetHistory(map, "asset_b", { inMs: 1000, outMs: 3000, bookmarks: [] });
    expect(redoB.restored?.inMs).toBe(2000);
    expect(redoB.counts).toEqual({ past: 1, future: 0 });
  });

  it("シナリオ 4: 3 形式ロギング表書出（0 件抑止・BOM・数式防御・内部 ID 非露出）と JSON 安全取込", () => {
    expect(exportSourceMonitorLogMarkdown("素材A", []).ok).toBe(false);
    expect(exportSourceMonitorLogCsv("素材A", []).ok).toBe(false);
    expect(exportSourceMonitorLogJson("素材A", []).ok).toBe(false);

    const list = [
      {
        name: "Bロール引き",
        note: "=SUM(A1:A2)",
        inMs: 500,
        outMs: 2500,
        favorite: true,
      },
    ];
    const md = exportSourceMonitorLogMarkdown("素材A", list, 30);
    const csv = exportSourceMonitorLogCsv("素材A", list, 30);
    const json = exportSourceMonitorLogJson("素材A", list);
    expect(md.ok && csv.ok && json.ok).toBe(true);
    if (!md.ok || !csv.ok || !json.ok) return;

    expect(csv.text.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv.text).toContain("'=SUM(A1:A2)");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(json.text).toContain(SOURCE_MONITOR_LOG_PACK_SCHEMA);
    expect(json.text).toContain(`"version": ${SOURCE_MONITOR_LOG_PACK_VERSION}`);

    // 内部識別子非露出
    const idRe = /"assetId"|"sourcePath"|"id"|clip_|src_/;
    expect(idRe.test(md.text)).toBe(false);
    expect(idRe.test(csv.text)).toBe(false);
    expect(idRe.test(json.text)).toBe(false);

    // 破損防御
    expect(importSourceMonitorLogPack("", list, 5000, "skip").ok).toBe(false);
    expect(importSourceMonitorLogPack("{broken", list, 5000, "skip").ok).toBe(false);
    expect(
      importSourceMonitorLogPack(
        JSON.stringify({ schema: "wrong", version: 1, bookmarks: [] }),
        list,
        5000,
        "skip",
      ).ok,
    ).toBe(false);

    // 重複 3 方針＋時刻クランプ＋IN/OUT 逆転補正＋制御文字除去
    const dirty = JSON.stringify({
      schema: SOURCE_MONITOR_LOG_PACK_SCHEMA,
      version: SOURCE_MONITOR_LOG_PACK_VERSION,
      bookmarks: [
        { name: "Bロール引き", note: "上書きメモ", inMs: 9000, outMs: 1200, favorite: false },
        { name: "制御\u0007区間\n", note: "メモ\u0000値", inMs: -50, outMs: 8000, favorite: true },
        { name: "   ", note: "空名無効", inMs: 0, outMs: 1000 },
      ],
    });

    const skipRes = importSourceMonitorLogPack(dirty, list, 5000, "skip");
    expect(skipRes.ok).toBe(true);
    if (skipRes.ok) {
      expect(skipRes.summary.skipped).toBe(1);
      expect(skipRes.summary.invalid).toBe(1);
      expect(skipRes.summary.normalized).toBeGreaterThan(0);
      const ctrl = skipRes.bookmarks.find((b) => b.name === "制御区間");
      expect(ctrl?.inMs).toBe(0);
      expect(ctrl?.outMs).toBe(5000);
      expect(ctrl?.note).toBe("メモ値");
    }

    const overwriteRes = importSourceMonitorLogPack(dirty, list, 5000, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (overwriteRes.ok) {
      expect(overwriteRes.summary.overwritten).toBe(1);
      const updated = overwriteRes.bookmarks.find((b) => b.name === "Bロール引き");
      expect(updated?.inMs).toBe(1200);
      expect(updated?.outMs).toBe(5000);
      expect(updated?.note).toBe("上書きメモ");
    }

    const renameRes = importSourceMonitorLogPack(dirty, list, 5000, "rename");
    expect(renameRes.ok).toBe(true);
    if (renameRes.ok) {
      expect(renameRes.summary.renamed).toBe(1);
      expect(renameRes.bookmarks.some((b) => b.name === "Bロール引き (2)")).toBe(true);
    }
  });

  it("シナリオ 5: ソースモニター初期描画に専用履歴・控え・ロギング共有バーが含まれる", () => {
    const stubStudio = {
      clientMode: "browser",
      timeline: null,
      mediaPool: [],
      mediaAssets: [],
      mediaThumbUrls: new Map(),
      loadedImages: new Map(),
      selectedTrackId: null,
    } as unknown as StudioStateController;
    const html = renderToStaticMarkup(createElement(SourceMonitorPanel, { studio: stubStudio }));
    expect(html).toContain('data-testid="source-log-bar"');
    expect(html).toContain('data-testid="source-undo-btn"');
    expect(html).toContain('data-testid="source-redo-btn"');
    expect(html).toContain('data-testid="source-bookmarks-toggle"');
    expect(html).toContain('data-testid="source-log-share-toggle"');
  });
});
