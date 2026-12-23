import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DELIVER_SOCIAL_PRESETS } from "../features/topbar/deliverPresetsEngine";
import {
  CSV_UTF8_BOM,
  countExportSettingsDiff,
  createExportHistory,
  deleteExportRecipe,
  EXPORT_HISTORY_LIMIT,
  EXPORT_RECIPE_PACK_SCHEMA,
  EXPORT_RECIPES_STORAGE_KEY,
  type ExportSettingsSnapshot,
  escapeCsvCell,
  exportDeliverySpecCsv,
  exportDeliverySpecJson,
  exportDeliverySpecMarkdown,
  filterAndSortExportRecipes,
  importExportRecipePack,
  loadExportRecipesFromStorage,
  pushExportHistory,
  redoExportHistory,
  sanitizeExportText,
  saveExportRecipe,
  saveExportRecipesToStorage,
  toggleExportRecipeFavorite,
  undoExportHistory,
} from "../features/topbar/exportPresetsStore";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? (map.get(k) ?? null) : null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
}

function makeSettings(overrides: Partial<ExportSettingsSnapshot> = {}): ExportSettingsSnapshot {
  return {
    target: "video",
    photoFormat: "png",
    photoScalePercent: 100,
    photoQuality: 90,
    videoFormat: "mp4_h264",
    videoResolutionId: "landscape_16_9",
    videoFps: 30,
    qualityPreset: "sns_standard",
    customBitrateKbps: null,
    rangeMode: "full",
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
    mixPreset: "full_mix",
    includeSubtitles: true,
    ...overrides,
  };
}

const origStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterEach(() => {
  if (origStorage) Object.defineProperty(globalThis, "localStorage", origStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

describe("Issue #961: 書き出し設定の裸ホバー統一・自作レシピ・二案比較・履歴・共有シナリオ", () => {
  it("シナリオ 1: ExportModal に裸の hover:brightness-・極小文字・無効透過が残っていない", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../features/topbar/ExportModal.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
  });

  it("シナリオ 2: 自作納品レシピの保存・永続化・破損復旧・★先頭固定・検索・削除・既定保護が機能する", () => {
    const storage = createMemoryStorage();
    expect(
      saveExportRecipe([], { name: DELIVER_SOCIAL_PRESETS[0].label, settings: makeSettings() }).ok,
    ).toBe(false);

    const s1 = saveExportRecipe([], {
      name: "顧客確認用軽量MP4",
      memo: "Slack添付向け",
      settings: makeSettings({ videoFps: 24 }),
    });
    expect(s1.ok).toBe(true);
    const s2 = saveExportRecipe(s1.nextRecipes, {
      name: "本番納品マスター",
      memo: "放送提出用",
      settings: makeSettings({ qualityPreset: "master" }),
    });
    expect(saveExportRecipesToStorage(s2.nextRecipes, storage)).toBe(true);

    const loaded = loadExportRecipesFromStorage(storage);
    expect(loaded.recovered).toBe(false);
    expect(loaded.recipes).toHaveLength(2);
    const favTarget = loaded.recipes.find((r) => r.name === "顧客確認用軽量MP4");
    const withFav = toggleExportRecipeFavorite(loaded.recipes, favTarget?.id ?? "");
    expect(filterAndSortExportRecipes(withFav, { query: "", favoriteOnly: false })[0].name).toBe(
      "顧客確認用軽量MP4",
    );
    expect(
      filterAndSortExportRecipes(withFav, { query: "放送", favoriteOnly: false }),
    ).toHaveLength(1);
    expect(deleteExportRecipe(withFav, favTarget?.id ?? "")).toHaveLength(1);

    storage.setItem(EXPORT_RECIPES_STORAGE_KEY, "{broken");
    expect(loadExportRecipesFromStorage(storage).recovered).toBe(true);
  });

  it("シナリオ 3: 2案差分カウントと専用 Undo/Redo（上限 50 段）が機能する", () => {
    const a = makeSettings();
    const b = makeSettings({ videoFormat: "webm_vp9", videoFps: 60, includeSubtitles: false });
    expect(countExportSettingsDiff(a, a)).toBe(0);
    expect(countExportSettingsDiff(a, b)).toBe(3);

    let hist = createExportHistory(a);
    for (let i = 0; i < EXPORT_HISTORY_LIMIT + 5; i += 1) {
      hist = pushExportHistory(hist, makeSettings({ videoFps: 15 + (i % 60) }));
    }
    expect(hist.past.length).toBe(EXPORT_HISTORY_LIMIT);
    const undone = undoExportHistory(hist);
    expect(undone).not.toBeNull();
    expect(undone ? redoExportHistory(undone.history) : null).not.toBeNull();
  });

  it("シナリオ 4: 3形式書出の内部ID/絶対パス非露出・CSV数式防御とJSON読込の重複3方針・サニタイズ・破損防御が機能する", () => {
    const saved = saveExportRecipe([], {
      name: "SNS共有レシピ",
      memo: "=SUM(1,2) /Users/editor/secret.mp4",
      settings: makeSettings(),
    });
    const input = {
      projectTitle: "案件テスト /home/dev/proj.sht",
      currentSettings: makeSettings(),
      estimatedBytes: 12 * 1024 * 1024,
      recipes: saved.nextRecipes,
    };
    expect(sanitizeExportText("確認 C:\\Users\\bob\\a.mp4\u0007")).toBe("確認 a.mp4");
    expect(escapeCsvCell("=cmd|x")).toBe("'=cmd|x");

    const md = exportDeliverySpecMarkdown(input);
    const csv = exportDeliverySpecCsv(input);
    const json = exportDeliverySpecJson(input);
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(json).toContain(EXPORT_RECIPE_PACK_SCHEMA);

    const leakPattern = /"id"\s*:|exp_rec_|presetId|projectId|\/Users\/|\/home\/|C:\\|file:\/\//;
    expect(md).not.toMatch(leakPattern);
    expect(csv).not.toMatch(leakPattern);
    expect(json).not.toMatch(leakPattern);

    expect(importExportRecipePack(saved.nextRecipes, json, "skip").skipped).toBe(1);
    expect(importExportRecipePack(saved.nextRecipes, json, "overwrite").overwritten).toBe(1);
    const renamed = importExportRecipePack(saved.nextRecipes, json, "rename");
    expect(renamed.added).toBe(1);
    expect(renamed.nextRecipes.some((r) => r.name === "SNS共有レシピ (2)")).toBe(true);
    expect(importExportRecipePack(saved.nextRecipes, "{broken", "skip").ok).toBe(false);
    expect(
      importExportRecipePack(saved.nextRecipes, JSON.stringify({ schema: "bad" }), "skip").ok,
    ).toBe(false);
  });
});
