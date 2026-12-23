import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_SIZE_PRESETS,
  type ProjectSettingsDraft,
} from "../features/topbar/ProjectSettingsModal";
import {
  CSV_UTF8_BOM,
  countProjectSettingsDiff,
  createProjectSettingsHistory,
  deleteCustomProjectPreset,
  escapeCsvCell,
  exportProjectSettingsCsv,
  exportProjectSettingsJson,
  exportProjectSettingsMarkdown,
  filterAndSortProjectPresets,
  importProjectSettingsJson,
  loadProjectPresetsFromStorage,
  PROJECT_SETTINGS_HISTORY_LIMIT,
  PROJECT_SETTINGS_PACK_SCHEMA,
  PROJECT_SETTINGS_STORAGE_KEY,
  pushProjectSettingsHistory,
  redoProjectSettingsHistory,
  sanitizeProjectText,
  saveCustomProjectPreset,
  saveProjectPresetsToStorage,
  toggleCustomProjectPresetFavorite,
  undoProjectSettingsHistory,
} from "../features/topbar/projectSettingsPresetStore";

function createMemoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear() {
      m.clear();
    },
    getItem(k: string) {
      return m.has(k) ? (m.get(k) ?? null) : null;
    },
    key(i: number) {
      return Array.from(m.keys())[i] ?? null;
    },
    removeItem(k: string) {
      m.delete(k);
    },
    setItem(k: string, v: string) {
      m.set(k, String(v));
    },
  };
}

const BASE: ProjectSettingsDraft = {
  width: 1920,
  height: 1080,
  fps: 30,
  colorSpace: "rec709",
  audioSampleRateHz: 48000,
  resizePolicy: "contain",
};

const origStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterEach(() => {
  if (origStorage) Object.defineProperty(globalThis, "localStorage", origStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

describe("Issue #978: 作品設定の独自規格プリセット・比較・履歴・仕様共有シナリオ", () => {
  it("シナリオ 1: 独自規格の保存・永続化・破損復旧・検索・★先頭固定・削除・既定4規格保護とトークン衛生", () => {
    const storage = createMemoryStorage();
    expect(
      saveCustomProjectPreset([], { name: PROJECT_SIZE_PRESETS[0].label, settings: BASE }).ok,
    ).toBe(false);
    const s1 = saveCustomProjectPreset([], {
      name: "テレビCM規格",
      memo: "放送局提出用",
      settings: { ...BASE, fps: 60 },
    });
    const s2 = saveCustomProjectPreset(s1.nextPresets, {
      name: "縦型SNS規格",
      memo: "リール広告",
      settings: { ...BASE, width: 1080, height: 1920 },
    });
    expect(saveProjectPresetsToStorage(s2.nextPresets, storage)).toBe(true);
    const loaded = loadProjectPresetsFromStorage(storage);
    expect(loaded.recovered).toBe(false);
    expect(loaded.presets).toHaveLength(2);
    const fav = toggleCustomProjectPresetFavorite(
      loaded.presets,
      loaded.presets.find((p) => p.name === "テレビCM規格")?.id ?? "",
    );
    expect(filterAndSortProjectPresets(fav, { query: "", favoriteOnly: false })[0].name).toBe(
      "テレビCM規格",
    );
    expect(filterAndSortProjectPresets(fav, { query: "広告", favoriteOnly: false })).toHaveLength(
      1,
    );
    expect(deleteCustomProjectPreset(fav, fav[0].id)).toHaveLength(1);
    storage.setItem(PROJECT_SETTINGS_STORAGE_KEY, "{broken");
    expect(loadProjectPresetsFromStorage(storage).recovered).toBe(true);

    const src = fs.readFileSync(
      path.resolve(__dirname, "../features/topbar/ProjectSettingsModal.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
  });

  it("シナリオ 2: 差分カウントと専用 Undo/Redo（上限 50 段）が機能する", () => {
    expect(countProjectSettingsDiff(BASE, BASE)).toBe(0);
    expect(
      countProjectSettingsDiff(BASE, { ...BASE, width: 1280, fps: 24, colorSpace: "display_p3" }),
    ).toBe(3);
    let hist = createProjectSettingsHistory(BASE);
    for (let i = 0; i < PROJECT_SETTINGS_HISTORY_LIMIT + 5; i += 1) {
      hist = pushProjectSettingsHistory(hist, { ...BASE, width: 1000 + i * 2 });
    }
    expect(hist.past.length).toBe(PROJECT_SETTINGS_HISTORY_LIMIT);
    const undone = undoProjectSettingsHistory(hist);
    expect(undone).not.toBeNull();
    expect(undone ? redoProjectSettingsHistory(undone.history) : null).not.toBeNull();
  });

  it("シナリオ 3: 3形式書出の0件ガード・内部ID/絶対パス非露出・CSV数式防御とJSON読込の重複3方針・サニタイズ・破損防御", () => {
    expect(exportProjectSettingsJson(BASE, []).ok).toBe(false);
    const saved = saveCustomProjectPreset([], {
      name: "共有規格A",
      memo: "=SUM(1,2) /Users/dev/a.sht",
      settings: BASE,
    });
    const md = exportProjectSettingsMarkdown(BASE, saved.nextPresets);
    const csv = exportProjectSettingsCsv(BASE, saved.nextPresets);
    const jsonRes = exportProjectSettingsJson(BASE, saved.nextPresets);
    expect(jsonRes.ok).toBe(true);
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=cmd|x")).toBe("'=cmd|x");
    expect(sanitizeProjectText("x C:\\Users\\bob\\p.sht\u0007")).toBe("x p.sht");
    expect(jsonRes.json).toContain(PROJECT_SETTINGS_PACK_SCHEMA);
    const leak = /"id"\s*:|ps_rec_|presetId|projectId|\/Users\/|\/home\/|C:\\|file:\/\//;
    expect(md).not.toMatch(leak);
    expect(csv).not.toMatch(leak);
    expect(jsonRes.json).not.toMatch(leak);
    expect(importProjectSettingsJson(saved.nextPresets, jsonRes.json, "skip").skipped).toBe(1);
    expect(
      importProjectSettingsJson(saved.nextPresets, jsonRes.json, "overwrite").overwritten,
    ).toBe(1);
    const renamed = importProjectSettingsJson(saved.nextPresets, jsonRes.json, "rename");
    expect(renamed.added).toBe(1);
    expect(renamed.nextPresets.some((p) => p.name === "共有規格A (2)")).toBe(true);
    expect(importProjectSettingsJson(saved.nextPresets, "{broken", "skip").ok).toBe(false);
    expect(
      importProjectSettingsJson(saved.nextPresets, JSON.stringify({ schema: "bad" }), "skip").ok,
    ).toBe(false);
  });
});
