import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { LensPerspectivePanel } from "../features/photo/LensPerspectivePanel";
import {
  applyLensPerspectivePreset,
  createDefaultLensPerspectiveConfig,
} from "../features/photo/lensPerspectiveEngine";
import {
  addLensProfile,
  applyLensCoreParams,
  clearLensClipboardForTests,
  copyLensCoreParamsToClipboard,
  countLensPerspectiveDiffItems,
  exportLensProfilePack,
  extractLensCoreParams,
  filterAndSortLensProfiles,
  formatLensImportSummary,
  importLensProfilePack,
  LENS_PROFILE_FAVORITES_STORAGE_KEY,
  LENS_PROFILE_PACK_FORMAT,
  LENS_PROFILE_PACK_VERSION,
  LENS_PROFILE_STORAGE_KEY,
  loadLensFavoriteIds,
  loadLensProfiles,
  readLensCoreParamsFromClipboard,
  saveLensFavoriteIds,
  saveLensProfiles,
} from "../features/photo/lensPerspectivePresetStore";

const PANEL_PATH = resolve(__dirname, "../features/photo/LensPerspectivePanel.tsx");

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

afterEach(() => {
  clearLensClipboardForTests();
});

describe("レンズ歪み・遠近補正 自作プロファイル・コピー貼付・A/B比較・JSON共有 (Issue #867)", () => {
  it("シナリオ 1: 自作プロファイルの保存・予約名/重複/空名ガード・★先頭固定・検索・破損復旧", () => {
    const storage = createMemoryStorage();
    const wide = extractLensCoreParams(applyLensPerspectivePreset("wide-angle-barrel"));
    const arch = extractLensCoreParams(applyLensPerspectivePreset("architecture-vertical"));

    expect(addLensProfile([], "  ", "メモ", wide).ok).toBe(false);
    expect(addLensProfile([], "広角樽型補正", "既定衝突", wide).ok).toBe(false);
    expect(addLensProfile([], "建物あおり補正", "既定衝突", arch).ok).toBe(false);
    expect(addLensProfile([], "斜めモックアップ", "既定衝突", wide).ok).toBe(false);

    const first = addLensProfile([], "24mm建築あおり", "夕景のビル撮影用", arch);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    expect(addLensProfile(first.profiles, "24mm建築あおり", "重複", wide).ok).toBe(false);

    const second = addLensProfile(first.profiles, "16mm室内広角", "不動産案件向け", wide);
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    saveLensProfiles(second.profiles, storage);
    saveLensFavoriteIds([second.added.id, "lpp_orphan_id"], storage);

    const loaded = loadLensProfiles(storage);
    expect(loaded).toHaveLength(2);
    const favs = loadLensFavoriteIds(new Set(loaded.map((p) => p.id)), storage);
    expect(favs).toEqual([second.added.id]);

    const sorted = filterAndSortLensProfiles(loaded, new Set(favs), "");
    expect(sorted[0]?.name).toBe("16mm室内広角");

    const searched = filterAndSortLensProfiles(loaded, new Set(favs), "夕景");
    expect(searched.map((p) => p.name)).toEqual(["24mm建築あおり"]);

    // Corrupted storage recovers cleanly
    storage.setItem(LENS_PROFILE_STORAGE_KEY, "{broken");
    storage.setItem(LENS_PROFILE_FAVORITES_STORAGE_KEY, "not-array");
    expect(loadLensProfiles(storage)).toEqual([]);
    expect(loadLensFavoriteIds(new Set(), storage)).toEqual([]);
  });

  it("シナリオ 2: ディープコピー貼付・バイパス独立 A/B 比較（最大 15 項目差分）", () => {
    const base = createDefaultLensPerspectiveConfig();
    const modified = {
      ...base,
      enabled: false,
      barrelDistortion: 42,
      chromaticRedCyan: 15,
      chromaticBlueYellow: -12,
      verticalKeystone: -30,
      horizontalKeystone: 18,
      autoScaleToFill: false,
      cornerPinEnabled: true,
      corners: {
        tl: { x: 0.1, y: 0.1 },
        tr: { x: 0.9, y: 0.12 },
        br: { x: 0.88, y: 0.92 },
        bl: { x: 0.08, y: 0.9 },
      },
    };
    const coreBase = extractLensCoreParams(base);
    const coreMod = extractLensCoreParams(modified);

    // All 15 fields differ (enabled is excluded so bypass stays independent!)
    expect(countLensPerspectiveDiffItems(coreBase, coreMod)).toBe(15);
    expect(countLensPerspectiveDiffItems(coreBase, coreBase)).toBe(0);

    // Applying core params preserves target's independent bypass state
    const applied = applyLensCoreParams({ ...base, enabled: false }, coreMod);
    expect(applied.enabled).toBe(false);
    expect(applied.barrelDistortion).toBe(42);

    // Deep-copy clipboard
    copyLensCoreParamsToClipboard(coreMod);
    const read1 = readLensCoreParamsFromClipboard();
    const read2 = readLensCoreParamsFromClipboard();
    expect(read1).toEqual(coreMod);
    expect(read1).not.toBe(read2);
    expect(read1?.corners.tl).not.toBe(read2?.corners.tl);
  });

  it("シナリオ 3: JSON 共有（0件ガード・内部ID非露出・重複3方針・範囲/非有限値/制御文字サニタイズ・破損防御）", () => {
    expect(exportLensProfilePack([]).ok).toBe(false);

    const arch = extractLensCoreParams(applyLensPerspectivePreset("architecture-vertical"));
    const first = addLensProfile([], "建築定番", "垂直補正用", arch);
    if (!first.ok) throw new Error("add failed");

    const exported = exportLensProfilePack(first.profiles, "2026-12-23T07:00:00.000Z");
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain("lpp_");
    expect(exported.json).not.toContain('"id"');

    // Empty / malformed / wrong format
    expect(importLensProfilePack("  ", first.profiles, "skip").ok).toBe(false);
    expect(importLensProfilePack("{bad", first.profiles, "skip").ok).toBe(false);
    expect(
      importLensProfilePack(
        JSON.stringify({ format: "other", version: 1, profiles: [] }),
        first.profiles,
        "skip",
      ).ok,
    ).toBe(false);

    const edgePack = JSON.stringify({
      format: LENS_PROFILE_PACK_FORMAT,
      version: LENS_PROFILE_PACK_VERSION,
      exportedAtIso: "2026-12-23T07:00:00.000Z",
      profiles: [
        {
          name: "建築定番",
          memo: "更新\u0007メモ",
          params: {
            barrelDistortion: 999,
            chromaticRedCyan: -999,
            chromaticBlueYellow: "bad",
            verticalKeystone: -999,
            horizontalKeystone: 999,
            autoScaleToFill: false,
            cornerPinEnabled: true,
            corners: {
              tl: { x: -2, y: 3 },
              tr: { x: 1, y: 0 },
              br: { x: 1, y: 1 },
              bl: { x: 0, y: 1 },
            },
          },
        },
        {
          name: "広角樽型補正",
          memo: "予約名拒否",
          params: arch,
        },
      ],
    });

    const skipRes = importLensProfilePack(edgePack, first.profiles, "skip");
    expect(skipRes.ok).toBe(true);
    if (skipRes.ok) {
      expect(skipRes.stats.skipped).toBe(1);
      expect(skipRes.stats.rejected).toBe(1);
    }

    const overwriteRes = importLensProfilePack(edgePack, first.profiles, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (overwriteRes.ok) {
      expect(overwriteRes.stats.overwritten).toBe(1);
      expect(overwriteRes.stats.rejected).toBe(1);
      expect(overwriteRes.stats.corrected).toBeGreaterThanOrEqual(7);
      const updated = overwriteRes.profiles[0];
      // Preserves internal ID on overwrite
      expect(updated?.id).toBe(first.added.id);
      expect(updated?.memo).toBe("更新メモ");
      expect(updated?.params.barrelDistortion).toBe(100);
      expect(updated?.params.chromaticRedCyan).toBe(-100);
      expect(updated?.params.chromaticBlueYellow).toBe(0);
      expect(updated?.params.verticalKeystone).toBe(-60);
      expect(updated?.params.horizontalKeystone).toBe(60);
      expect(updated?.params.corners.tl).toEqual({ x: 0, y: 1 });
      expect(formatLensImportSummary(overwriteRes.stats)).toContain("上書き 1件");
    }

    const renameRes = importLensProfilePack(edgePack, first.profiles, "rename");
    expect(renameRes.ok).toBe(true);
    if (renameRes.ok) {
      expect(renameRes.stats.added).toBe(1);
      expect(renameRes.profiles[1]?.name).toBe("建築定番 (2)");
    }
  });

  it("シナリオ 4: トークン衛生検査・単一「重複時」ラベル・SSR 描画に内部 ID 漏れがない", () => {
    const panelSrc = readFileSync(PANEL_PATH, "utf8");
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.\d+)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/\btext-white\b/);
    expect(panelSrc).not.toMatch(/\b(?:border|bg|text)-(?:emerald|rose|violet|amber|sky|cyan)-/);
    expect(panelSrc).not.toMatch(/hover:brightness-/);
    expect((panelSrc.match(/重複時/g) ?? []).length).toBe(1);

    const html = renderToStaticMarkup(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1920,
        canvasHeight: 1080,
        config: createDefaultLensPerspectiveConfig(),
        profileStorage: createMemoryStorage(),
        defaultProfilesOpen: true,
        defaultShareOpen: true,
        onChange: () => {},
      }),
    );

    expect(html).toContain('data-testid="lens-ops-bar"');
    expect(html).toContain('data-testid="lens-copy-btn"');
    expect(html).toContain('data-testid="lens-paste-btn"');
    expect(html).toContain('data-testid="lens-undo-btn"');
    expect(html).toContain('data-testid="lens-redo-btn"');
    expect(html).toContain('data-testid="lens-remember-a-btn"');
    expect(html).toContain('data-testid="lens-ab-toggle-btn"');
    expect(html).toContain('data-testid="lens-profiles-section"');
    expect(html).toContain('data-testid="lens-json-drawer"');
    expect(html).not.toContain("lpp_");
  });
});
