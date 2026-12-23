import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  createDefaultPhotoColorWheels,
  PhotoColorWheelsPanel,
  updatePhotoColorWheel,
} from "../features/inspector/PhotoColorWheelsPanel";
import {
  areWheelsParamsEqual,
  countWheelsDiffFields,
  exportPhotoWheelsPackJson,
  filterWheelsLooks,
  getPhotoWheelsPresetStoreState,
  PHOTO_WHEELS_PACK_SCHEMA,
  PHOTO_WHEELS_PRESETS_STORAGE_KEY,
  photoWheelsPresetActions,
} from "../features/inspector/photoColorWheelsPresetStore";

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

const graded = updatePhotoColorWheel(
  updatePhotoColorWheel(createDefaultPhotoColorWheels(), "lift", { x: -0.3, y: 0.1, luma: -0.2 }),
  "gain",
  { x: 0.35, y: 0.2, luma: 0.25 },
);

describe("写真カラーホイールの自作ルック管理・コピー貼付・2案比較・取り消し・共有 (Issue #781)", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    photoWheelsPresetActions.resetStoreForTests(true);
  });

  it("シナリオ 1: 自作ルックの保存・メモ・お気に入り固定・検索・削除・孤立ID除外・破損復旧", () => {
    expect(photoWheelsPresetActions.saveLook("   ", "メモ", graded).ok).toBe(false);

    const s1 = photoWheelsPresetActions.saveLook("夕景ティール&オレンジ", "逆光向け", graded);
    expect(s1.ok).toBe(true);
    expect(photoWheelsPresetActions.saveLook("  夕景ティール&オレンジ  ", "重複", graded).ok).toBe(
      false,
    );
    const s2 = photoWheelsPresetActions.saveLook(
      "昭和フィルム調",
      "黄ばみ強め",
      updatePhotoColorWheel(createDefaultPhotoColorWheels(), "gamma", {
        x: 0.4,
        y: -0.1,
        luma: 0.1,
      }),
    );
    expect(s2.ok).toBe(true);
    const id2 = s2.look?.id ?? "";
    expect(photoWheelsPresetActions.toggleFavorite(id2)).toBe(true);

    const looks = getPhotoWheelsPresetStoreState().looks;
    expect(filterWheelsLooks(looks, "", false).map((l) => l.name)).toEqual([
      "昭和フィルム調",
      "夕景ティール&オレンジ",
    ]);
    expect(filterWheelsLooks(looks, "", true).map((l) => l.name)).toEqual(["昭和フィルム調"]);
    expect(filterWheelsLooks(looks, "逆光", false).map((l) => l.name)).toEqual([
      "夕景ティール&オレンジ",
    ]);

    const saved = JSON.parse(
      globalThis.localStorage.getItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY) ?? "{}",
    ) as { favoriteIds?: string[] };
    saved.favoriteIds = [...(saved.favoriteIds ?? []), "orphan_id"];
    globalThis.localStorage.setItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY, JSON.stringify(saved));
    photoWheelsPresetActions.resetStoreForTests(false);
    photoWheelsPresetActions.hydrateFromStorage();
    const restored = getPhotoWheelsPresetStoreState().looks;
    expect(restored).toHaveLength(2);
    expect(restored[0].favorite).toBe(true);
    expect(restored[1].params.lift.luma).toBe(-0.2);

    expect(photoWheelsPresetActions.deleteLook(restored[0].id)).toBe(true);
    expect(getPhotoWheelsPresetStoreState().looks).toHaveLength(1);

    globalThis.localStorage.setItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY, "{broken-json");
    photoWheelsPresetActions.hydrateFromStorage();
    expect(getPhotoWheelsPresetStoreState().looks).toEqual([]);
  });

  it("シナリオ 2: コピーのディープコピー独立性・未コピー無効表示・差分項目数", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(PhotoColorWheelsPanel, {
        studio: { clientMode: "browser", project: null } as unknown as StudioStateController,
        wheels: graded,
      }),
    );
    expect(emptyHtml).toMatch(/data-testid="photo-wheels-paste-btn"[^>]*disabled=""/);
    expect(emptyHtml).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(emptyHtml).not.toMatch(/disabled:opacity-\d+/);

    const src = JSON.parse(JSON.stringify(graded)) as typeof graded;
    photoWheelsPresetActions.copyParams(src);
    src.lift.luma = 0.9;
    expect(getPhotoWheelsPresetStoreState().clipboard?.params.lift.luma).toBe(-0.2);

    expect(countWheelsDiffFields(graded, graded)).toBe(0);
    const modified = updatePhotoColorWheel(graded, "gamma", { x: 0.2, y: 0, luma: 0.1 });
    expect(countWheelsDiffFields(graded, modified)).toBe(2);
    expect(areWheelsParamsEqual(graded, modified)).toBe(false);
  });

  it("シナリオ 3: 実描画で全日本語操作が揃い、内部ID非露出・10px未満・disabled:opacity・固定色文字なし", async () => {
    photoWheelsPresetActions.saveLook("夜景ネオン", "歩道橋の夜景", graded);
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "wheels-781",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const html = renderToStaticMarkup(
      createElement(PhotoColorWheelsPanel, {
        studio: { clientMode: "browser", project } as unknown as StudioStateController,
        project,
        wheels: graded,
      }),
    );
    for (const label of [
      "戻す",
      "進む",
      "コピー",
      "貼付",
      "案A控え",
      "共有",
      "自作カラールック",
      "夜景ネオン",
      "歩道橋の夜景",
      "全リセット",
    ]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain("pwl_");
    expect(html).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(html).not.toMatch(/disabled:opacity-\d+/);
    expect(html).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(html).not.toContain("text-[#e07070]");
    expect(html).not.toContain("text-[#58c488]");
    expect(html).not.toContain("text-[#6fa4fa]");

    const src = readFileSync(
      resolve(process.cwd(), "src/features/inspector/PhotoColorWheelsPanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(src).not.toMatch(/disabled:opacity-\d+/);
  });

  it("シナリオ 4: JSON 共有パック書出（0件ガード・内部ID非露出）と重複3方針・範囲補正・制御文字除去・破損防御", () => {
    expect(exportPhotoWheelsPackJson().ok).toBe(false);

    const s1 = photoWheelsPresetActions.saveLook("定番ルックA", "標準", graded);
    const id1 = s1.look?.id ?? "";
    photoWheelsPresetActions.toggleFavorite(id1);

    const exported = exportPhotoWheelsPackJson();
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(PHOTO_WHEELS_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("pwl_");

    expect(photoWheelsPresetActions.importPackJson("{bad", "skip").ok).toBe(false);
    expect(
      photoWheelsPresetActions.importPackJson(
        JSON.stringify({ schema: "other", looks: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(
      photoWheelsPresetActions.importPackJson(
        JSON.stringify({ schema: PHOTO_WHEELS_PACK_SCHEMA, looks: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(getPhotoWheelsPresetStoreState().looks).toHaveLength(1);

    const incoming = JSON.stringify({
      schema: PHOTO_WHEELS_PACK_SCHEMA,
      looks: [
        {
          name: "定番ルックA\u0007",
          note: "上書きメモ\n2行目",
          favorite: false,
          params: {
            lift: { x: 3, y: 4, luma: 0.5 }, // 半径5 → 単位円へ補正
            gamma: { x: "bad", y: 0, luma: 9 }, // 不正型・範囲外
            gain: { x: 0.1, y: 0.1, luma: -0.3 },
          },
        },
        {
          name: "新規ルックB",
          note: "新規",
          favorite: true,
          params: {
            lift: { x: 0, y: 0, luma: 0 },
            gamma: { x: 0.2, y: -0.2, luma: 0.1 },
            gain: { x: 0, y: 0, luma: 0 },
          },
        },
      ],
    });

    const skipRes = photoWheelsPresetActions.importPackJson(incoming, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.added).toBe(1);
    expect(skipRes.skipped).toBe(1);
    expect(skipRes.adjusted).toBe(1);

    const overwriteRes = photoWheelsPresetActions.importPackJson(incoming, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(2);
    expect(overwriteRes.message).toContain("取り込み完了:");

    const after = getPhotoWheelsPresetStoreState().looks;
    const a = after.find((l) => l.name === "定番ルックA");
    expect(a?.id).toBe(id1);
    expect(a?.favorite).toBe(true);
    expect(a?.note).toBe("上書きメモ 2行目");
    expect(Math.hypot(a?.params.lift.x ?? 9, a?.params.lift.y ?? 9)).toBeLessThanOrEqual(1.0001);
    expect(a?.params.gamma.x).toBe(0);
    expect(a?.params.gamma.luma).toBe(1);

    const renameRes = photoWheelsPresetActions.importPackJson(incoming, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(2);
  });
});
