import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HistoryPanel } from "../features/history/HistoryPanel";
import {
  clearHistoryBookmarks,
  countActiveHistoryBookmarks,
  filterHistoryEntries,
  HISTORY_BOOKMARKS_STORAGE_KEY,
  loadHistoryBookmarks,
  saveHistoryBookmarks,
  toggleHistoryBookmark,
} from "../features/history/historyFilterEngine";
import { createHistoryStore } from "../features/history/historyStore";
import {
  computeSnapshotDiffSummary,
  type ProjectSnapshotRecord,
} from "../features/history/snapshotCompareEngine";
import { createSnapshotCompareStore } from "../features/history/snapshotCompareStore";
import {
  CUSTOM_CANVAS_PRESETS_STORAGE_KEY,
  clearCustomCanvasPresets,
  computeScaledCanvasDimensions,
  loadCustomCanvasPresets,
  PHOTO_CANVAS_SIZE_PRESETS,
  removeCustomCanvasPreset,
  saveCustomCanvasPresets,
  validateAndCreateCustomCanvasPreset,
} from "../features/photo/canvasSizeEngine";
import {
  buildSnsVariantFilename,
  CUSTOM_SNS_VARIANTS_STORAGE_KEY,
  clearCustomSnsVariants,
  createDefaultSnsVariants,
  loadCustomSnsVariants,
  removeCustomSnsVariant,
  saveCustomSnsVariants,
  validateAndCreateCustomSnsVariant,
} from "../features/photo/snsBatchExportEngine";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  clearHistoryBookmarks();
  clearCustomCanvasPresets();
  clearCustomSnsVariants();
});

afterEach(() => {
  clearHistoryBookmarks();
  clearCustomCanvasPresets();
  clearCustomSnsVariants();
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("Issue #590: 統合履歴検索・ブックマーク・スナップショット差分・キャンバス倍率/カスタム・SNSカスタム展開", () => {
  it("シナリオ1: 操作履歴のキーワード検索・ブックマーク絞込・永続化・存在しないID除外・破損JSON復旧が動作する", () => {
    const store = createHistoryStore<{ step: number }>({ maxEntries: 50 });
    const e1 = store.pushEntry({
      label: "マスク境界を調整",
      workspace: "photo",
      summary: "ぼかし 12px",
      snapshot: { step: 1 },
    });
    const e2 = store.pushEntry({
      label: "色調補正（Exposure）",
      workspace: "timeline",
      summary: "明るさ +0.4 / マスク連動",
      snapshot: { step: 2 },
    });
    store.pushEntry({
      label: "字幕テロップを追加",
      workspace: "timeline",
      summary: "冒頭タイトル",
      snapshot: { step: 3 },
    });

    const entries = store.getState().entries;

    // 横断検索（ラベル＋詳細）
    const maskHits = filterHistoryEntries({
      entries,
      workspaceFilter: "all",
      query: "マスク",
      bookmarksOnly: false,
      bookmarkedIds: new Set(),
    });
    expect(maskHits).toHaveLength(2);

    // 大文字小文字非区別検索
    const exposureHits = filterHistoryEntries({
      entries,
      workspaceFilter: "all",
      query: "exposure",
      bookmarksOnly: false,
      bookmarkedIds: new Set(),
    });
    expect(exposureHits.map((x) => x.entry.id)).toEqual([e2.id]);

    // 検索 0 件
    const emptyHits = filterHistoryEntries({
      entries,
      workspaceFilter: "all",
      query: "存在しない操作XYZ",
      bookmarksOnly: false,
      bookmarkedIds: new Set(),
    });
    expect(emptyHits).toHaveLength(0);

    // ブックマーク追加・永続化・存在しない古い ID は件数に含めない
    let marks = toggleHistoryBookmark([], e1.id);
    marks = toggleHistoryBookmark(marks, "deleted_old_step");
    saveHistoryBookmarks(marks);
    const reloaded = loadHistoryBookmarks();
    expect(reloaded).toContain(e1.id);
    const markSet = new Set(reloaded);
    expect(countActiveHistoryBookmarks(entries, markSet)).toBe(1);

    const bookmarkedOnly = filterHistoryEntries({
      entries,
      workspaceFilter: "all",
      query: "",
      bookmarksOnly: true,
      bookmarkedIds: markSet,
    });
    expect(bookmarkedOnly.map((x) => x.entry.id)).toEqual([e1.id]);

    // 破損 JSON 安全復旧
    globalThis.localStorage.setItem(HISTORY_BOOKMARKS_STORAGE_KEY, "{broken-json");
    expect(loadHistoryBookmarks()).toEqual([]);

    // HistoryPanel 描画スモーク（検索欄・ブックマークボタンあり）
    const html = renderToStaticMarkup(createElement(HistoryPanel, { store }));
    expect(html).toContain('data-testid="history-search-input"');
    expect(html).toContain('data-testid="history-bookmarks-only-btn"');
    expect(html).toContain('data-testid="history-bookmark-toggle"');
    expect(html).not.toContain("bg-[#3a2f1a]");
  });

  it("シナリオ2: スナップショット空白改名を拒否し、2案間の差分サマリーと変化なし判定を正確に返す", () => {
    const compareStore = createSnapshotCompareStore({ projectId: "proj_590" });
    const snapA = compareStore.captureSnapshot("初稿 A案", "構成確認", "photo", {
      canvasWidth: 1280,
      canvasHeight: 720,
      layerCount: 2,
      mediaAssetCount: 1,
      timeline: {
        totalDurationMs: 5000,
        tracks: [{ id: "v1", clips: [{ id: "c1", startMs: 0, durationMs: 5000 }] }],
      },
    });
    const snapB = compareStore.captureSnapshot("完成候補 B案", "書き出し前", "timeline", {
      canvasWidth: 1920,
      canvasHeight: 1080,
      layerCount: 4,
      mediaAssetCount: 3,
      timeline: {
        totalDurationMs: 8500,
        tracks: [
          {
            id: "v1",
            clips: [
              { id: "c1", startMs: 0, durationMs: 4000 },
              { id: "c2", startMs: 4000, durationMs: 4500 },
              { id: "c3", startMs: 8500, durationMs: 0 },
            ],
          },
          {
            id: "s1",
            subtitleCues: [
              { id: "sub1", startMs: 0, endMs: 2000 },
              { id: "sub2", startMs: 2500, endMs: 5000 },
            ],
          },
        ],
      },
    });

    // 空白改名は拒否され元の名前を維持
    expect(compareStore.renameSnapshot(snapB.id, "   ")).toBeNull();
    const afterReject = compareStore.getState().snapshots.find((s) => s.id === snapB.id);
    expect(afterReject?.name).toBe("完成候補 B案");

    // 有効な名前変更
    const renamed = compareStore.renameSnapshot(snapB.id, "最終候補 B案", "確認済み");
    expect(renamed?.name).toBe("最終候補 B案");

    const diff = computeSnapshotDiffSummary(
      snapA as ProjectSnapshotRecord,
      (renamed ?? snapB) as ProjectSnapshotRecord,
    );
    expect(diff).toContain("レイヤー数: 2 → 4 (+2)");
    expect(diff).toContain("クリップ数: 1 → 3 (+2)");
    expect(diff).toContain("トラック数: 1 → 2 (+1)");
    expect(diff).toContain("字幕数: 0 → 2 (+2)");
    expect(diff).toContain("素材数: 1 → 3 (+2)");
    expect(diff).toContain("解像度: 1280×720 → 1920×1080");
    expect(diff).toContain("総尺: 5.0秒 → 8.5秒");

    // 同一スナップショット比較
    expect(
      computeSnapshotDiffSummary(snapA as ProjectSnapshotRecord, snapA as ProjectSnapshotRecord),
    ).toEqual(["構成数値に差分なし（細部調整のみ）"]);
  });

  it("シナリオ3: キャンバス倍率計算（50%/150%/200%・クランプ）とカスタムサイズ保存・重複/不正値拒否・標準保護", () => {
    expect(computeScaledCanvasDimensions(1280, 720, 50)).toEqual({
      width: 640,
      height: 360,
      clamped: false,
    });
    expect(computeScaledCanvasDimensions(1280, 720, 150)).toEqual({
      width: 1920,
      height: 1080,
      clamped: false,
    });
    expect(computeScaledCanvasDimensions(1280, 720, 200)).toEqual({
      width: 2560,
      height: 1440,
      clamped: false,
    });
    // 上下限クランプ
    expect(computeScaledCanvasDimensions(6000, 4000, 200)).toEqual({
      width: 8192,
      height: 8000,
      clamped: true,
    });
    expect(computeScaledCanvasDimensions(80, 80, 50)).toEqual({
      width: 64,
      height: 64,
      clamped: true,
    });

    // 不正値拒否
    expect(validateAndCreateCustomCanvasPreset("   ", 1200, 630, []).ok).toBe(false);
    expect(validateAndCreateCustomCanvasPreset("小さすぎ", 32, 630, []).ok).toBe(false);
    expect(validateAndCreateCustomCanvasPreset("大きすぎ", 1200, 9999, []).ok).toBe(false);
    expect(validateAndCreateCustomCanvasPreset("NaN値", Number.NaN, 630, []).ok).toBe(false);

    // 正常保存・永続化・重複拒否
    const created = validateAndCreateCustomCanvasPreset("記事見出し", 1200, 630, []);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    saveCustomCanvasPresets(created.nextPresets);
    const reloaded = loadCustomCanvasPresets();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]).toMatchObject({ label: "記事見出し", width: 1200, height: 630 });

    expect(validateAndCreateCustomCanvasPreset("記事見出し", 1200, 630, reloaded).ok).toBe(false);
    expect(
      validateAndCreateCustomCanvasPreset(PHOTO_CANVAS_SIZE_PRESETS[0].label, 1280, 720, reloaded)
        .ok,
    ).toBe(false);

    // 標準プリセットは削除対象外
    expect(removeCustomCanvasPreset(reloaded, PHOTO_CANVAS_SIZE_PRESETS[0].id)).toHaveLength(1);
    expect(removeCustomCanvasPreset(reloaded, created.preset.id)).toHaveLength(0);

    // 破損 JSON 復旧
    globalThis.localStorage.setItem(CUSTOM_CANVAS_PRESETS_STORAGE_KEY, "not-json");
    expect(loadCustomCanvasPresets()).toEqual([]);
  });

  it("シナリオ4: SNS 一括展開カスタムサイズの検証・永続化・同一寸法の衝突回避・既定比率保護", () => {
    const base = createDefaultSnsVariants();

    // 不正値拒否
    expect(validateAndCreateCustomSnsVariant("", 1200, 630, base).ok).toBe(false);
    expect(validateAndCreateCustomSnsVariant("極小", 20, 20, base).ok).toBe(false);
    expect(validateAndCreateCustomSnsVariant("極大", 10000, 500, base).ok).toBe(false);

    // 同じ寸法・異なる日本語名でも一意ID・ファイル名非衝突
    const c1 = validateAndCreateCustomSnsVariant("記事アイキャッチA", 1200, 630, base);
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;
    const withC1 = [...base, c1.variant];

    // 同名重複拒否
    expect(validateAndCreateCustomSnsVariant("記事アイキャッチa", 1200, 630, withC1).ok).toBe(
      false,
    );

    const c2 = validateAndCreateCustomSnsVariant("記事アイキャッチB", 1200, 630, withC1);
    expect(c2.ok).toBe(true);
    if (!c2.ok) return;
    expect(c2.variant.id).not.toBe(c1.variant.id);
    expect(buildSnsVariantFilename("banner", c1.variant, "png")).not.toBe(
      buildSnsVariantFilename("banner", c2.variant, "png"),
    );

    const combined = [...withC1, c2.variant];
    saveCustomSnsVariants(combined);
    const reloaded = loadCustomSnsVariants();
    expect(reloaded).toHaveLength(2);
    expect(reloaded.every((item) => item.isCustom)).toBe(true);

    // 既定の SNS 比率は削除不可、カスタムのみ削除可能
    const standardId = base[0].id;
    expect(removeCustomSnsVariant(combined, standardId).some((v) => v.id === standardId)).toBe(
      true,
    );
    const afterRemove = removeCustomSnsVariant(combined, c1.variant.id);
    expect(afterRemove.some((v) => v.id === c1.variant.id)).toBe(false);
    expect(afterRemove.some((v) => v.id === c2.variant.id)).toBe(true);

    // 破損 JSON 復旧
    globalThis.localStorage.setItem(CUSTOM_SNS_VARIANTS_STORAGE_KEY, "{invalid");
    expect(loadCustomSnsVariants()).toEqual([]);
  });
});
