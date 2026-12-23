import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StoryboardCutEditor } from "../features/storyboard/StoryboardCutEditor";
import {
  addCutPreset,
  BUILT_IN_CUT_PRESETS,
  buildCutCsvReport,
  buildCutJsonPack,
  buildCutMarkdownReport,
  CUT_DURATION_MAX_MS,
  CUT_DURATION_MIN_MS,
  CUT_PACK_SCHEMA,
  CUT_PACK_VERSION,
  CUT_PRESETS_STORAGE_KEY,
  type CutStorageLike,
  captureCutSnapshot,
  computeCutAbDiff,
  createCutHistory,
  deleteCutPreset,
  filterAndSortCutPresets,
  hasCutInternalLeak,
  importCutJsonPack,
  loadCutClipboard,
  loadCutPresets,
  MAX_CUT_HISTORY,
  pushCutHistory,
  redoCutHistory,
  saveCutClipboard,
  saveCutPresets,
  toggleFavoriteCutPreset,
  undoCutHistory,
} from "../features/storyboard/storyboardCutPresetsStore";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";

function makeMemoryStorage(): CutStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("Issue #1041: 絵コンテカット編集の演出テンプレート・カット間流用・2案比較・カット表共有", () => {
  it("シナリオ 1: 既定4テンプレートを保護し、独自テンプレートの永続化・破損復旧・★先頭固定・検索・削除が機能する", () => {
    const storage = makeMemoryStorage();
    const initial = loadCutPresets(storage);
    expect(initial).toHaveLength(BUILT_IN_CUT_PRESETS.length);

    expect(
      addCutPreset(initial, {
        name: "会話バスト",
        memo: "上書き試行",
        payload: { durationMs: 2500, dialogue: "", directionNotes: "", audioLabel: "" },
      }).ok,
    ).toBe(false);
    expect(deleteCutPreset(initial, initial[0].id).ok).toBe(false);

    const added1 = addCutPreset(initial, {
      name: "夕景ロング余韻",
      memo: "章末カット cut_secret_1 /home/user/board.png",
      payload: {
        durationMs: 5200,
        dialogue: "また明日。",
        directionNotes: "ゆっくりフェードアウト",
        audioLabel: "夕暮れの風",
      },
    });
    const added2 = addCutPreset(added1.presets, {
      name: "決意アップ",
      memo: "決めセリフ専用クローズアップ",
      payload: {
        durationMs: 2400,
        dialogue: "行くぞ。",
        directionNotes: "一瞬の無音から寄り",
        audioLabel: "ドラムロール",
      },
    });

    const saved1 = added2.presets.find((p) => p.name === "夕景ロング余韻");
    expect(saved1?.memo).not.toContain("cut_secret_1");
    expect(saved1?.memo).not.toContain("/home/user/");

    const pinned = toggleFavoriteCutPreset(added2.presets, added1.affectedId ?? "");
    expect(saveCutPresets(pinned.presets, storage)).toBe(true);

    const reloaded = loadCutPresets(storage);
    expect(filterAndSortCutPresets(reloaded, "")[0].name).toBe("夕景ロング余韻");
    expect(filterAndSortCutPresets(reloaded, "決めセリフ")).toHaveLength(1);
    expect(deleteCutPreset(reloaded, added2.affectedId ?? "").ok).toBe(true);

    storage.setItem(CUT_PRESETS_STORAGE_KEY, "{broken");
    expect(loadCutPresets(storage)).toHaveLength(BUILT_IN_CUT_PRESETS.length);
  });

  it("シナリオ 2: カット間コピー＆貼付（内部ID非露出）・2案A/B比較・最大50段階専用履歴が機能する", () => {
    const storage = makeMemoryStorage();
    saveCutClipboard(
      {
        durationMs: 3500,
        dialogue: "おはよう cut_abc123",
        directionNotes: "明るくパン /home/user/a.mov",
        audioLabel: "朝のチャイム",
      },
      storage,
    );
    const pasted = loadCutClipboard(storage);
    expect(pasted?.durationMs).toBe(3500);
    expect(pasted?.dialogue).not.toContain("cut_abc123");
    expect(pasted?.directionNotes).not.toContain("/home/user/");

    const snapA = captureCutSnapshot("案A", {
      durationMs: 3000,
      dialogue: "テスト",
      directionNotes: "固定",
      audioLabel: "",
    });
    const snapB = captureCutSnapshot("案B", {
      durationMs: 4500,
      dialogue: "テスト改",
      directionNotes: "ズーム",
      audioLabel: "環境音",
    });
    const diff = computeCutAbDiff(snapA, snapB);
    expect(diff?.durationDeltaMs).toBe(1500);
    expect(diff?.changedCount).toBe(4);
    expect(computeCutAbDiff(snapA, null)).toBeNull();

    let hist = createCutHistory(snapA.payload);
    hist = pushCutHistory(hist, snapA.payload);
    expect(hist.past).toHaveLength(0);
    for (let i = 1; i <= 55; i++) {
      hist = pushCutHistory(
        hist,
        { ...snapA.payload, durationMs: 1000 + i * 100 },
        MAX_CUT_HISTORY,
      );
    }
    expect(hist.past).toHaveLength(MAX_CUT_HISTORY);
    const before = hist.present;
    const undone = undoCutHistory(hist);
    expect(undone.future).toHaveLength(1);
    expect(redoCutHistory(undone).present).toEqual(before);
  });

  it("シナリオ 3: 3形式カット表（MD/BOM付CSV数式防御/JSON 0件案内）と重複3方針・範囲補正付きJSON読込", () => {
    const basePresets = loadCutPresets(null);
    const payload = {
      durationMs: 3200,
      dialogue: "さあ出発だ",
      directionNotes: "寄りから引き",
      audioLabel: "足音SE",
    };

    const emptyPack = buildCutJsonPack({
      cutCode: "C-01",
      cutTitle: "導入",
      payload,
      presets: basePresets,
    });
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(hasCutInternalLeak(emptyPack.json)).toBe(false);

    const withCustom = addCutPreset(basePresets, {
      name: "=SUM(1,2)カット",
      memo: "@cmd char_99 C:\\secret\\img.png",
      payload,
    });

    const md = buildCutMarkdownReport({
      cutCode: "C-01",
      cutTitle: "導入",
      payload,
      presets: withCustom.presets,
    });
    expect(md).toContain("# カット演出表：C-01 導入");
    expect(hasCutInternalLeak(md)).toBe(false);

    const csv = buildCutCsvReport({
      cutCode: "C-01",
      cutTitle: "導入",
      payload,
      presets: withCustom.presets,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,2)カット");
    expect(hasCutInternalLeak(csv)).toBe(false);

    expect(importCutJsonPack("{invalid", withCustom.presets, "skip").ok).toBe(false);
    expect(
      importCutJsonPack(
        JSON.stringify({ schema: "bad", version: 99, presets: [] }),
        withCustom.presets,
        "skip",
      ).ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      schema: CUT_PACK_SCHEMA,
      version: CUT_PACK_VERSION,
      presets: [
        {
          name: "=SUM(1,2)カット\u0007",
          memo: "更新メモ",
          favorite: true,
          payload: {
            durationMs: 9_999_999,
            dialogue: "更新",
            directionNotes: "パン",
            audioLabel: "",
          },
        },
        {
          name: "導入ロング",
          memo: "既定衝突",
          payload: { durationMs: 50, dialogue: "", directionNotes: "", audioLabel: "" },
        },
      ],
    });

    expect(importCutJsonPack(incoming, withCustom.presets, "skip").skipped).toBe(2);

    const overwritten = importCutJsonPack(incoming, withCustom.presets, "overwrite");
    expect(overwritten.overwritten).toBe(1);
    expect(overwritten.skipped).toBe(1);
    const updated = overwritten.presets.find((p) => p.name === "=SUM(1,2)カット");
    expect(updated?.memo).toBe("更新メモ");
    expect(updated?.payload.durationMs).toBe(CUT_DURATION_MAX_MS);

    const renamed = importCutJsonPack(incoming, withCustom.presets, "rename");
    expect(renamed.renamed).toBe(2);
    const renamedBuiltIn = renamed.presets.find((p) => p.name.includes("導入ロング (2)"));
    expect(renamedBuiltIn?.payload.durationMs).toBe(CUT_DURATION_MIN_MS);
  });

  it("シナリオ 4: StoryboardCutEditor が高コントラスト・未定義CSS変数ゼロ・単一重複ラベル・内部記号非露出を満たす", () => {
    const firstCut = createDefaultStoryboardCuts()[0];
    const html = renderToStaticMarkup(
      createElement(StoryboardCutEditor, {
        cut: firstCut,
        screeningOrder: 1,
        fps: 30,
        mediaPool: [],
        mediaThumbUrls: new Map(),
        onUpdateCut: () => {},
        onSetDurationMs: () => {},
        onNudgeDurationMs: () => {},
        onSetRoughBoard: () => {},
        onReplaceWithFinalMedia: () => {},
        onToggleFinalMedia: () => {},
        onClearFinalMedia: () => {},
        onUpdateStoryContext: () => {},
      }),
    );

    expect(html).toContain('data-testid="cut-preset-ops-bar"');
    expect(html).not.toContain("text-[var(--text-muted)]");
    expect(html).not.toContain("重複時の扱い");
    expect(hasCutInternalLeak(html)).toBe(false);

    const src = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/StoryboardCutEditor.tsx"),
      "utf8",
    );
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);
  });
});
