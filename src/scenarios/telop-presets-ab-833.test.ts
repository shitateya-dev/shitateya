import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TextWarpTelopPanel } from "../features/photo/TextWarpTelopPanel";
import {
  applyTelopStylePreset,
  createDefaultTextWarpTelopConfig,
  TELOP_STYLE_PRESETS,
} from "../features/photo/textWarpTelopEngine";
import {
  areTelopConfigsEqual,
  clearTelopClipboard,
  copyTelopConfigToClipboard,
  countTelopConfigDiff,
  deleteTelopPreset,
  detectActiveTelopPresetId,
  exportTelopPackJson,
  filterTelopPresets,
  importTelopPackJson,
  loadTelopPresets,
  readTelopConfigFromClipboard,
  saveTelopPreset,
  TELOP_PACK_SCHEMA,
  TELOP_PRESET_STORAGE_KEY,
  toggleTelopFavorite,
} from "../features/photo/textWarpTelopPresetStore";

function installMemoryStorage(): {
  data: Map<string, string>;
  restore: () => void;
} {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: storage },
  });
  return {
    data,
    restore() {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: previousWindow,
      });
    },
  };
}

describe("Issue #833: ワープ・袋文字の自作スタイル・比較・履歴・共有シナリオ", () => {
  let mem: ReturnType<typeof installMemoryStorage>;

  beforeEach(() => {
    mem = installMemoryStorage();
    clearTelopClipboard();
  });

  afterEach(() => {
    clearTelopClipboard();
    mem.restore();
  });

  it("シナリオ 1: 自作スタイル永続化・既定6種予約保護・★先頭固定・検索・削除・破損復旧が動作する", () => {
    const gold = applyTelopStylePreset("youtube_shock_gold");
    let store = loadTelopPresets();

    // 既定6種の名前は予約扱い
    const reserved = saveTelopPreset(store, {
      name: TELOP_STYLE_PRESETS[0].label,
      note: "上書き試行",
      config: gold,
    });
    expect(reserved.error).toContain("予約");
    expect(reserved.savedStyle).toBeNull();

    const first = saveTelopPreset(store, {
      name: "ニュース強調赤",
      note: "速報バナー向け",
      config: { ...gold, warp: { ...gold.warp, bendPercent: 40 } },
    });
    expect(first.error).toBeNull();
    store = first.nextState;

    const second = saveTelopPreset(store, {
      name: "柔らかい見出し",
      note: "日常Vlog向け",
      config: applyTelopStylePreset("soft_pop_pastel"),
    });
    store = second.nextState;

    if (!first.savedStyle) throw new Error("missing savedStyle");
    store = toggleTelopFavorite(store, first.savedStyle.id);
    expect(filterTelopPresets(store, "", false)[0]?.name).toBe("ニュース強調赤");
    expect(filterTelopPresets(store, "vlog", false).map((s) => s.name)).toEqual(["柔らかい見出し"]);
    expect(filterTelopPresets(store, "", true).map((s) => s.name)).toEqual(["ニュース強調赤"]);

    // 再読込＆破損JSON復旧
    expect(loadTelopPresets().styles).toHaveLength(2);
    mem.data.set(TELOP_PRESET_STORAGE_KEY, "{broken");
    expect(loadTelopPresets().styles).toEqual([]);

    const deleted = deleteTelopPreset(store, first.savedStyle.id);
    expect(deleted.styles).toHaveLength(1);
    expect(deleted.favoriteIds).toEqual([]);
  });

  it("シナリオ 2: 厳密一致による既定プリセット強調整合・ディープコピー貼付・差分算出が成立する", () => {
    const gold = applyTelopStylePreset("youtube_shock_gold");
    expect(detectActiveTelopPresetId(gold)).toBe("youtube_shock_gold");

    // 1項目でも手動変更したら presetId が残っていても既定一致は null
    const edited = { ...gold, warp: { ...gold.warp, bendPercent: 45 } };
    expect(detectActiveTelopPresetId(edited)).toBeNull();

    const copied = copyTelopConfigToClipboard(edited);
    expect(areTelopConfigsEqual(copied, edited)).toBe(true);
    const pasted = readTelopConfigFromClipboard();
    expect(pasted).not.toBeNull();
    if (!pasted) return;
    expect(countTelopConfigDiff(gold, pasted)).toBe(1);
  });

  it("シナリオ 3: JSON共有パックは0件ガード・内部ID非露出・重複3方針・範囲/色/列挙サニタイズ・破損防御を満たす", () => {
    const empty = exportTelopPackJson({ styles: [], favoriteIds: [] });
    expect(empty.json).toBeNull();
    expect(empty.error).toBeTruthy();

    const gold = applyTelopStylePreset("youtube_shock_gold");
    let store = saveTelopPreset(loadTelopPresets(), {
      name: "定番ゴールド改",
      note: "旧メモ",
      config: gold,
    }).nextState;
    const origId = store.styles[0].id;
    store = toggleTelopFavorite(store, origId);

    const exported = exportTelopPackJson(store);
    expect(exported.json).toBeTruthy();
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain('"presetId"');
    expect(exported.json).not.toContain("twp_");

    expect(importTelopPackJson(store, "{bad", "skip").error).toBeTruthy();
    expect(
      importTelopPackJson(store, JSON.stringify({ schema: "other", styles: [] }), "skip").error,
    ).toBeTruthy();

    const dirtyPack = JSON.stringify({
      schema: TELOP_PACK_SCHEMA,
      exportedAt: "2026-12-23T00:00:00.000Z",
      styles: [
        {
          name: "定番ゴールド改\u0007",
          note: "上書きメモ\u0000",
          favorite: false,
          config: {
            enabled: true,
            warp: {
              kind: "unknown",
              bendPercent: 999,
              horizontalDistort: -99,
              verticalDistort: 99,
            },
            outlines: [
              { enabled: true, color: "not-a-color", widthPx: 100 },
              { enabled: false, color: "#abc", widthPx: -5 },
              { enabled: false, color: "#ff0000", widthPx: 4 },
            ],
            gradientFill: {
              enabled: true,
              angleDeg: 720,
              stops: [
                { offset: -1, color: "bad" },
                { offset: 0.5, color: "#123456" },
                { offset: 2, color: "#abcdef" },
              ],
            },
            shadow: {
              enabled: true,
              color: "oops",
              offsetX: 99,
              offsetY: -99,
              blurPx: 99,
              opacity: 2,
            },
          },
        },
        {
          name: TELOP_STYLE_PRESETS[0].label,
          note: "予約名テスト",
          favorite: true,
          config: gold,
        },
      ],
    });

    const skipped = importTelopPackJson(store, dirtyPack, "skip");
    expect(skipped.skippedCount).toBe(2);

    const overwritten = importTelopPackJson(store, dirtyPack, "overwrite");
    expect(overwritten.overwrittenCount).toBe(1);
    expect(overwritten.skippedCount).toBe(1);
    expect(overwritten.adjustedCount).toBeGreaterThan(8);
    const updated = overwritten.nextState.styles.find((s) => s.name === "定番ゴールド改");
    expect(updated?.id).toBe(origId);
    expect(overwritten.nextState.favoriteIds).toContain(origId);
    expect(updated?.note).toBe("上書きメモ");
    expect(updated?.config.warp.kind).toBe("none");
    expect(updated?.config.warp.bendPercent).toBe(100);
    expect(updated?.config.warp.horizontalDistort).toBe(-50);
    expect(updated?.config.warp.verticalDistort).toBe(50);
    expect(updated?.config.outlines[0].widthPx).toBe(32);
    expect(updated?.config.outlines[1].color).toBe("#aabbcc");
    expect(updated?.config.gradientFill.angleDeg).toBe(360);
    expect(updated?.config.shadow.opacity).toBe(1);

    const renamed = importTelopPackJson(store, dirtyPack, "rename");
    expect(renamed.renamedCount).toBe(2);
    expect(renamed.nextState.styles).toHaveLength(3);
  });

  it("シナリオ 4: パネル描画で単一リセット契約・10px以上・透過無効なし・操作バー＆自作欄を確認する", () => {
    const html = renderToStaticMarkup(
      createElement(TextWarpTelopPanel, {
        config: createDefaultTextWarpTelopConfig(),
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(html.match(/>リセット</g) ?? []).toHaveLength(1);
    expect(html).not.toContain("text-[9px]");
    expect(html).not.toContain("text-[8px]");
    expect(html).not.toContain("disabled:opacity-40");
    expect(html).toContain('data-testid="telop-ops-bar"');
    expect(html).toContain('data-testid="telop-custom-styles-section"');
    expect(html).not.toContain("twp_");
  });
});
