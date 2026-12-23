import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_TRACK_MATTE_PRESETS,
  CSV_UTF8_BOM,
  captureTrackMatteAbSlot,
  combineAndFilterTrackMattePresets,
  compareTrackMatteSnapshots,
  createTrackMatteHistory,
  deleteTrackMattePreset,
  escapeCsvCell,
  exportTrackMatteCsv,
  exportTrackMatteJson,
  exportTrackMatteMarkdown,
  importTrackMatteJson,
  loadTrackMatteCustomPresets,
  persistTrackMatteCustomPresets,
  pushTrackMatteHistory,
  redoTrackMatteHistory,
  saveTrackMattePreset,
  TRACK_MATTE_HISTORY_LIMIT,
  TRACK_MATTE_PACK_SCHEMA,
  TRACK_MATTE_STORAGE_KEY,
  toggleTrackMattePresetFavorite,
  undoTrackMatteHistory,
} from "../features/timeline/trackMattePresetStore";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("Issue #1028: トラックマットスタジオ独自レシピ・2案比較・履歴・指示表共有", () => {
  it("シナリオ 1: 独自レシピの保存・永続化・★先頭固定・検索・削除・既定3種保護・破損復旧", () => {
    const storage = createMemoryStorage();
    storage.setItem(TRACK_MATTE_STORAGE_KEY, "{broken");
    expect(loadTrackMatteCustomPresets(storage)).toEqual([]);

    expect(BUILTIN_TRACK_MATTE_PRESETS).toHaveLength(3);
    expect(
      saveTrackMattePreset([], {
        name: "題字ワイプ標準",
        settings: {
          mode: "alpha",
          featherPx: 2,
          hideMatteSource: true,
          previewViewMode: "composite",
        },
      }).ok,
    ).toBe(false);
    expect(deleteTrackMattePreset([], "builtin_title_wipe").ok).toBe(false);

    const s1 = saveTrackMattePreset([], {
      name: "柔らかテロップ抜き",
      memo: "番組OP /Users/alice/op.mov",
      settings: {
        mode: "alpha",
        featherPx: 4.5,
        hideMatteSource: true,
        previewViewMode: "composite",
      },
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    expect(s1.saved.memo).not.toContain("/Users/alice");

    const s2 = saveTrackMattePreset(s1.presets, {
      name: "強反転ロゴ",
      memo: "スポンサー画面用",
      settings: {
        mode: "alpha_inverted",
        featherPx: 1.0,
        hideMatteSource: false,
        previewViewMode: "matte_overlay",
      },
    });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;

    const starred = toggleTrackMattePresetFavorite(s2.presets, s1.saved.id);
    expect(persistTrackMatteCustomPresets(starred, storage)).toBe(true);
    const reloaded = loadTrackMatteCustomPresets(storage);
    expect(reloaded).toHaveLength(2);

    const combined = combineAndFilterTrackMattePresets(reloaded, "", false);
    expect(combined).toHaveLength(5);
    expect(combined[0]?.name).toBe("柔らかテロップ抜き");
    expect(combined[0]?.favorite).toBe(true);

    expect(combineAndFilterTrackMattePresets(reloaded, "スポンサー", false)).toHaveLength(1);
    expect(combineAndFilterTrackMattePresets(reloaded, "", true)).toHaveLength(1);

    const del = deleteTrackMattePreset(reloaded, reloaded[1].id);
    expect(del.ok && del.presets.length === 1).toBe(true);
  });

  it("シナリオ 2: 専用 50 段 Undo / Redo 上限と既存比較ビュー非干渉の 2 案 A / B 比較", () => {
    let history = createTrackMatteHistory();
    let current = {
      mode: "alpha" as const,
      featherPx: 0,
      hideMatteSource: true,
      previewViewMode: "composite" as const,
    };

    for (let i = 1; i <= TRACK_MATTE_HISTORY_LIMIT + 5; i += 1) {
      history = pushTrackMatteHistory(history, current);
      current = { ...current, featherPx: Math.min(40, i * 0.5) };
    }
    expect(history.past).toHaveLength(TRACK_MATTE_HISTORY_LIMIT);

    const undone = undoTrackMatteHistory(history, current);
    expect(undone.snapshot).not.toBeNull();
    if (!undone.snapshot) return;
    expect(undone.history.future).toHaveLength(1);
    const redone = redoTrackMatteHistory(undone.history, undone.snapshot);
    expect(redone.snapshot?.featherPx).toBe(current.featherPx);

    const slotA = captureTrackMatteAbSlot("A", {
      mode: "alpha",
      featherPx: 2,
      hideMatteSource: true,
      previewViewMode: "composite",
    });
    const slotB = captureTrackMatteAbSlot("B", {
      mode: "luma_inverted",
      featherPx: 10,
      hideMatteSource: false,
      previewViewMode: "matte_overlay",
    });
    expect(compareTrackMatteSnapshots(slotA.snapshot, slotB.snapshot).diffCount).toBe(4);
    expect(compareTrackMatteSnapshots(slotA.snapshot, slotA.snapshot).diffCount).toBe(0);
  });

  it("シナリオ 3: 3 形式指示表書出（0件ガード・UTF-8 BOM＋数式防御・内部ID/絶対パス非露出）と重複3方針・異常値防御 JSON 取込", () => {
    expect(exportTrackMatteJson([]).ok).toBe(false);

    const saved = saveTrackMattePreset([], {
      name: "=SUM(A1:A2)",
      memo: "C:\\work\\matte.png /home/bob/bg.mov file:///tmp/x",
      favorite: true,
      settings: {
        mode: "luma",
        featherPx: 6,
        hideMatteSource: true,
        previewViewMode: "split_compare",
      },
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const md = exportTrackMatteMarkdown(
      saved.saved.settings,
      "風景カット",
      "動く題字",
      saved.presets,
    );
    const csv = exportTrackMatteCsv(saved.saved.settings, "風景カット", "動く題字", saved.presets);
    const json = exportTrackMatteJson(saved.presets);
    expect(md.ok && csv.ok && json.ok).toBe(true);
    if (!md.ok || !csv.ok || !json.ok) return;

    expect(csv.content.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(csv.content).toContain("'=SUM(A1:A2)");

    for (const content of [md.content, csv.content, json.content]) {
      expect(content).not.toContain(saved.saved.id);
      expect(content).not.toContain("matteClipId");
      expect(content).not.toContain("clip_");
      expect(content).not.toContain("__demo_");
      expect(content).not.toContain("C:\\work");
      expect(content).not.toContain("/home/bob");
      expect(content).not.toContain("file://");
    }

    expect(importTrackMatteJson(json.content, saved.presets, "skip").skipped).toBe(1);
    expect(importTrackMatteJson(json.content, saved.presets, "overwrite").overwritten).toBe(1);
    const renamed = importTrackMatteJson(json.content, saved.presets, "rename");
    expect(renamed.renamed === 1 && renamed.presets.length === 2).toBe(true);

    expect(importTrackMatteJson("{invalid", saved.presets, "skip").ok).toBe(false);
    expect(
      importTrackMatteJson(JSON.stringify({ schema: "bad", presets: [] }), saved.presets, "skip")
        .ok,
    ).toBe(false);

    const dirty = JSON.stringify({
      schema: TRACK_MATTE_PACK_SCHEMA,
      presets: [
        { name: "題字ワイプ標準", settings: { mode: "alpha", featherPx: 2 } },
        {
          name: "異常値レシピ",
          memo: "ok\u0007 /Users/eve/t.png",
          settings: {
            mode: "invalid_mode",
            featherPx: 999,
            previewViewMode: "unknown_view",
          },
        },
      ],
    });
    const dirtyRes = importTrackMatteJson(dirty, [], "skip");
    expect(dirtyRes.ok).toBe(true);
    expect(dirtyRes.rejected).toBe(1);
    expect(dirtyRes.added).toBe(1);
    expect(dirtyRes.sanitizedCount).toBe(3);
    const imp = dirtyRes.presets[0];
    expect(imp?.memo).not.toContain("/Users/eve");
    expect(imp?.memo).not.toContain("\u0007");
    expect(imp?.settings.mode).toBe("alpha");
    expect(imp?.settings.featherPx).toBe(40);
    expect(imp?.settings.previewViewMode).toBe("composite");
  });

  it("シナリオ 4: トークン衛生・単一重複ラベル・未定義 CSS 変数 0 件", () => {
    const src = readFileSync(
      path.resolve(process.cwd(), "src/features/timeline/TrackMatteStudioModal.tsx"),
      "utf8",
    );
    const theme = readFileSync(path.resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    expect(src.match(/重複時の扱い:/g)?.length ?? 0).toBe(1);
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    const vars = Array.from(
      new Set(Array.from(src.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1])),
    );
    const missing = vars.filter((v) => !theme.includes(`${v}:`));
    expect(missing).toEqual([]);
  });
});
