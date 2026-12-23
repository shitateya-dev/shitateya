import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { FilmLookPanel } from "../features/timeline/FilmLookPanel";
import {
  areFilmLookSpecsEqual,
  buildFilmLookPresetSpec,
  countFilmLookSpecDiffFields,
  FILM_LOOK_PRESETS,
} from "../features/timeline/filmLookEngine";
import {
  exportFilmLookPresetPackJson,
  FILM_LOOK_PACK_SCHEMA,
  FILM_LOOK_PRESETS_STORAGE_KEY,
  filmLookPresetActions,
  filterFilmLookRecipes,
  getFilmLookPresetStoreState,
} from "../features/timeline/filmLookPresetStore";
import { filmLookActions } from "../features/timeline/filmLookStore";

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
      return map.has(key) ? (map.get(key) ?? null) : null;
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

describe("フィルムルック・ハレーションの自作レシピ管理・横断コピー貼付・2案比較・取り消し・共有 (Issue #746)", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    filmLookActions.resetAll({ clearStorage: true });
    filmLookPresetActions.resetStoreForTests(true);
  });

  it("シナリオ 1: 自作レシピの保存・メモ・お気に入り固定・検索・削除・既定6種保護・孤立ID除外・破損復旧", () => {
    const cinema = buildFilmLookPresetSpec("cinema_2383");

    // 空白名・既定6種（label・shortLabel）衝突を拒否
    expect(filmLookPresetActions.saveRecipe("   ", "メモ", cinema).ok).toBe(false);
    for (const builtIn of FILM_LOOK_PRESETS) {
      expect(filmLookPresetActions.saveRecipe(` ${builtIn.label} `, "衝突", cinema).ok).toBe(false);
      expect(filmLookPresetActions.saveRecipe(builtIn.shortLabel, "衝突", cinema).ok).toBe(false);
    }

    // 2件保存＆重複名拒否
    const s1 = filmLookPresetActions.saveRecipe("夜の街・弱ハレ16mm", "ネオン強めのカット向け", {
      ...buildFilmLookPresetSpec("neon_night_halation"),
      halationStrength: 0.48,
      grainSize: "16mm",
    });
    expect(s1.ok).toBe(true);
    expect(filmLookPresetActions.saveRecipe("  夜の街・弱ハレ16mm  ", "重複", cinema).ok).toBe(
      false,
    );

    const s2 = filmLookPresetActions.saveRecipe(
      "昭和回想・強フェード8mm",
      "温かい退色と粗い粒子",
      buildFilmLookPresetSpec("retro_8mm"),
    );
    expect(s2.ok).toBe(true);
    const id2 = s2.recipe?.id ?? "";
    expect(filmLookPresetActions.toggleFavorite(id2)).toBe(true);

    // お気に入り先頭固定＆お気に入りのみ絞込＆メモ検索
    const allSorted = filterFilmLookRecipes(getFilmLookPresetStoreState().recipes, "", false);
    expect(allSorted.map((r) => r.name)).toEqual(["昭和回想・強フェード8mm", "夜の街・弱ハレ16mm"]);
    expect(
      filterFilmLookRecipes(getFilmLookPresetStoreState().recipes, "", true).map((r) => r.name),
    ).toEqual(["昭和回想・強フェード8mm"]);
    expect(
      filterFilmLookRecipes(getFilmLookPresetStoreState().recipes, "ネオン強め", false).map(
        (r) => r.name,
      ),
    ).toEqual(["夜の街・弱ハレ16mm"]);

    // 永続化・再読込（孤立 favoriteIds 自動除外）
    const savedRaw = JSON.parse(
      globalThis.localStorage.getItem(FILM_LOOK_PRESETS_STORAGE_KEY) ?? "{}",
    ) as { favoriteIds?: string[] };
    savedRaw.favoriteIds = [...(savedRaw.favoriteIds ?? []), "orphan_missing_id"];
    globalThis.localStorage.setItem(FILM_LOOK_PRESETS_STORAGE_KEY, JSON.stringify(savedRaw));

    filmLookPresetActions.resetStoreForTests(false);
    filmLookPresetActions.hydrateFromStorage();
    const restored = getFilmLookPresetStoreState().recipes;
    expect(restored).toHaveLength(2);
    expect(restored[0].name).toBe("昭和回想・強フェード8mm");
    expect(restored[0].favorite).toBe(true);

    // 既定6種IDは削除不能、自作レシピは削除可能
    expect(filmLookPresetActions.deleteRecipe(FILM_LOOK_PRESETS[0].id)).toBe(false);
    expect(filmLookPresetActions.deleteRecipe(restored[0].id)).toBe(true);
    expect(getFilmLookPresetStoreState().recipes).toHaveLength(1);

    // 破損 JSON は空一覧へ安全復旧
    globalThis.localStorage.setItem(FILM_LOOK_PRESETS_STORAGE_KEY, "{broken-json");
    filmLookPresetActions.hydrateFromStorage();
    expect(getFilmLookPresetStoreState().recipes).toEqual([]);
  });

  it("シナリオ 2: クリップ横断コピー＆貼付のディープコピー独立性と未コピー無効表示", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(FilmLookPanel, {
        spec: buildFilmLookPresetSpec("cinema_2383"),
        onChange: () => {},
        onReset: () => {},
      }),
    );
    expect(emptyHtml).toMatch(/data-testid="film-look-paste-btn"[^>]*disabled=""/);
    expect(emptyHtml).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(emptyHtml).not.toMatch(/disabled:opacity-\d+/);

    const clipA = buildFilmLookPresetSpec("warm_35mm");
    filmLookPresetActions.copySpec(clipA);
    const clipAEdited = { ...clipA, halationStrength: 0.1 };
    expect(getFilmLookPresetStoreState().clipboard?.spec.halationStrength).toBe(
      clipA.halationStrength,
    );
    expect(
      areFilmLookSpecsEqual(
        getFilmLookPresetStoreState().clipboard?.spec ?? clipAEdited,
        clipAEdited,
      ),
    ).toBe(false);

    // クリップ B へ貼付後（presetId: null）、既定 6 種ボタンハイライトがすべて false になること
    const pasted = {
      ...(getFilmLookPresetStoreState().clipboard?.spec ?? clipA),
      presetId: null,
    };
    const pastedHtml = renderToStaticMarkup(
      createElement(FilmLookPanel, {
        spec: pasted,
        onChange: () => {},
        onReset: () => {},
      }),
    );
    for (const preset of FILM_LOOK_PRESETS) {
      expect(pastedHtml).toMatch(
        new RegExp(`data-testid="film-look-preset-${preset.id}"[^>]*aria-pressed="false"`),
      );
    }
  });

  it("シナリオ 3: 差分項目数計算・等値比較がハレーション／ブルーム／粒子／仕上げ／splitTone／monochrome を正確に検知", () => {
    const base = buildFilmLookPresetSpec("cinema_2383");
    expect(countFilmLookSpecDiffFields(base, base)).toBe(0);

    const modified = {
      ...base,
      halationStrength: 0.72,
      grainSize: "8mm" as const,
      shadowFade: 0.2,
      monochrome: true,
    };
    expect(countFilmLookSpecDiffFields(base, modified)).toBe(4);
    expect(areFilmLookSpecsEqual(base, modified)).toBe(false);
  });

  it("シナリオ 4: JSON 共有パック書出（0件ガード・内部ID非露出）と重複3方針・既定6種保護・範囲補正・制御文字除去・破損防御", () => {
    expect(exportFilmLookPresetPackJson().ok).toBe(false);

    const s1 = filmLookPresetActions.saveRecipe(
      "映画調・メインA",
      "標準カット用",
      buildFilmLookPresetSpec("cinema_2383"),
    );
    expect(s1.ok).toBe(true);
    const id1 = s1.recipe?.id ?? "";
    filmLookPresetActions.toggleFavorite(id1);

    const exported = exportFilmLookPresetPackJson();
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(FILM_LOOK_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("flp_");

    // 破損 JSON / スキーマ違い / 空配列を拒否し既存レシピを壊さない
    expect(filmLookPresetActions.importPresetPackJson("{not-json", "skip").ok).toBe(false);
    expect(
      filmLookPresetActions.importPresetPackJson(
        JSON.stringify({ schema: "invalid", recipes: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(
      filmLookPresetActions.importPresetPackJson(
        JSON.stringify({ schema: FILM_LOOK_PACK_SCHEMA, recipes: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(getFilmLookPresetStoreState().recipes).toHaveLength(1);

    const incoming = JSON.stringify({
      schema: FILM_LOOK_PACK_SCHEMA,
      recipes: [
        {
          name: "映画調・メインA\u0007",
          note: "上書きメモ\n2行目",
          favorite: false,
          params: {
            halationStrength: 1.5, // → 1.0 補正
            halationThreshold: 0.1, // → 0.5 補正
            halationSpread: 2.0, // → 1.0 補正
            halationHueShift: -50, // → -20 補正
            bloomStrength: -0.5, // → 0 補正
            bloomRadius: 5, // → 1 補正
            grainAmount: 9, // → 1 補正
            grainSize: "70mm", // 不正 → 35mm 補正
            warmth: 3, // → 1 補正
            shadowFade: 0.9, // → 0.35 補正
            vignette: 2, // → 1 補正
            splitTone: 5, // → 1 補正
            monochrome: "yes", // 不正型 → false 補正
          },
        },
        {
          name: FILM_LOOK_PRESETS[0].label, // 既定名衝突 → 上書きでも別名追加保護
          note: "既定保護テスト",
          favorite: false,
          params: {
            halationStrength: 0.3,
            halationThreshold: 0.78,
            halationSpread: 0.45,
            halationHueShift: 0,
            bloomStrength: 0.2,
            bloomRadius: 0.4,
            grainAmount: 0.2,
            grainSize: "16mm",
            warmth: 0.1,
            shadowFade: 0.05,
            vignette: 0.2,
          },
        },
        {
          name: "新規モノクロ検証",
          note: "街スナップ",
          favorite: true,
          params: {
            halationStrength: 0.2,
            halationThreshold: 0.8,
            halationSpread: 0.4,
            halationHueShift: 0,
            bloomStrength: 0.3,
            bloomRadius: 0.5,
            grainAmount: 0.45,
            grainSize: "16mm",
            warmth: 0,
            shadowFade: 0.1,
            vignette: 0.3,
            monochrome: true,
          },
        },
      ],
    });

    // 1) スキップ方針
    const skipRes = filmLookPresetActions.importPresetPackJson(incoming, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.added).toBe(1);
    expect(skipRes.skipped).toBe(2);
    expect(skipRes.adjusted).toBe(1);

    // 2) 上書き方針（既存ID＆お気に入り維持・範囲補正・既定名保護）
    const overwriteRes = filmLookPresetActions.importPresetPackJson(incoming, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(2);
    expect(overwriteRes.renamed).toBe(1);
    expect(overwriteRes.adjusted).toBe(1);
    expect(overwriteRes.message).toContain("取り込み完了:");

    const after = getFilmLookPresetStoreState().recipes;
    const mainA = after.find((r) => r.name === "映画調・メインA");
    expect(mainA?.id).toBe(id1);
    expect(mainA?.favorite).toBe(true);
    expect(mainA?.note).toBe("上書きメモ 2行目");
    expect(mainA?.params.halationStrength).toBe(1);
    expect(mainA?.params.halationThreshold).toBe(0.5);
    expect(mainA?.params.grainSize).toBe("35mm");
    expect(mainA?.params.shadowFade).toBe(0.35);
    expect(mainA?.params.monochrome).toBe(false);
    expect(after.some((r) => r.name.startsWith(`${FILM_LOOK_PRESETS[0].label} (`))).toBe(true);

    // 3) 別名追加方針
    const renameRes = filmLookPresetActions.importPresetPackJson(incoming, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(3);
  });

  it("シナリオ 5: UI 描画に全日本語操作が揃い、内部 ID 非露出・10px 未満・disabled:opacity・裸の brightness がない", () => {
    filmLookPresetActions.saveRecipe(
      "夕景ノスタルジア",
      "逆光の人物向け",
      buildFilmLookPresetSpec("warm_35mm"),
    );
    const html = renderToStaticMarkup(
      createElement(FilmLookPanel, {
        spec: buildFilmLookPresetSpec("cinema_2383"),
        disabled: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );

    expect(html).toContain("戻す");
    expect(html).toContain("進む");
    expect(html).toContain("コピー");
    expect(html).toContain("貼付");
    expect(html).toContain("案A控え");
    expect(html).toContain("共有");
    expect(html).toContain("自作フィルムレシピ");
    expect(html).toContain("夕景ノスタルジア");
    expect(html).toContain("逆光の人物向け");
    expect(html).not.toContain("flp_");
    expect(html).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(html).not.toMatch(/disabled:opacity-\d+/);
    expect(html).not.toMatch(/(?<!enabled:)hover:brightness-/);
  });
});
