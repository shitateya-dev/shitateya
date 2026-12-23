import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { PowerGradesGalleryPanel } from "../features/timeline/PowerGradesGalleryPanel";
import {
  BUILTIN_POWER_GRADES,
  DEFAULT_GRADE_PASTE_MASK,
  type PowerGradeStill,
} from "../features/timeline/powerGradesEngine";
import {
  countPowerGradeSnapshotDiffs,
  createPowerGradeHistory,
  extractPowerGradeSnapshot,
  filterAndSortPowerGradeStills,
  findPowerGradeSensitiveLeaks,
  formatPowerGradesCsv,
  formatPowerGradesJsonPack,
  formatPowerGradesMarkdown,
  loadFavoritePowerGradeIds,
  MAX_POWER_GRADE_HISTORY,
  POWER_GRADE_FAVORITES_STORAGE_KEY,
  POWER_GRADE_PACK_FORMAT,
  planPowerGradesPackImport,
  pushPowerGradeHistory,
  redoPowerGradeHistory,
  saveFavoritePowerGradeIds,
  toggleFavoritePowerGradeId,
  undoPowerGradeHistory,
} from "../features/timeline/powerGradesPresetStore";

const memoryStorage = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return memoryStorage.size;
  },
  clear() {
    memoryStorage.clear();
  },
  getItem(key: string) {
    return memoryStorage.get(key) ?? null;
  },
  key(index: number) {
    return [...memoryStorage.keys()][index] ?? null;
  },
  removeItem(key: string) {
    memoryStorage.delete(key);
  },
  setItem(key: string, value: string) {
    memoryStorage.set(key, value);
  },
};

function withMockWindow(fn: () => void): void {
  const prev = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: mockLocalStorage },
  });
  try {
    fn();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", { configurable: true, value: prev });
    }
  }
}

function makeCustomStill(id: string, name: string, exposure = 0.5): PowerGradeStill {
  const base = BUILTIN_POWER_GRADES[0];
  return {
    ...base,
    id,
    name,
    category: "custom",
    builtIn: false,
    recipe: {
      ...base.recipe,
      color: { ...base.recipe.color, exposure },
    },
  };
}

describe("Issue #1082: パワーグレード 10px以上化・検索・お気に入り固定・2案比較・履歴・3形式共有", () => {
  beforeEach(() => {
    memoryStorage.clear();
  });

  it("S1: 検索・★お気に入り先頭固定・永続化復旧・既定保護", () => {
    withMockWindow(() => {
      const stills = [...BUILTIN_POWER_GRADES, makeCustomStill("pg_c1", "朝活ナチュラル", 0.4)];
      const favId = BUILTIN_POWER_GRADES[BUILTIN_POWER_GRADES.length - 1].id;
      const favs = toggleFavoritePowerGradeId([], favId);
      saveFavoritePowerGradeIds(favs);

      expect(loadFavoritePowerGradeIds()).toContain(favId);
      const sorted = filterAndSortPowerGradeStills(stills, "all", loadFavoritePowerGradeIds(), "");
      expect(sorted.items[0].id).toBe(favId);

      const hit = filterAndSortPowerGradeStills(stills, "all", favs, "朝活");
      expect(hit.items).toHaveLength(1);
      expect(hit.items[0].name).toBe("朝活ナチュラル");

      const empty = filterAndSortPowerGradeStills(stills, "all", favs, "該当なしxyz");
      expect(empty.items).toHaveLength(0);
      expect(empty.totalInCategory).toBe(stills.length);

      mockLocalStorage.setItem(POWER_GRADE_FAVORITES_STORAGE_KEY, "{broken");
      expect(loadFavoritePowerGradeIds()).toEqual([]);
    });
  });

  it("S2: 2案A/B差分件数・専用Undo/Redo（50段階上限・無変更除外・Redoクリア）", () => {
    const snapA = extractPowerGradeSnapshot(BUILTIN_POWER_GRADES[0]);
    const snapB = extractPowerGradeSnapshot(makeCustomStill("pg_b", "強コントラスト", 1.2));
    expect(countPowerGradeSnapshotDiffs(snapA, snapA)).toBe(0);
    expect(countPowerGradeSnapshotDiffs(snapA, snapB)).toBeGreaterThanOrEqual(1);
    expect(countPowerGradeSnapshotDiffs(null, snapB)).toBe(0);

    let hist = createPowerGradeHistory(snapA);
    expect(undoPowerGradeHistory(hist)).toBe(hist);
    expect(redoPowerGradeHistory(hist)).toBe(hist);

    hist = pushPowerGradeHistory(hist, snapA);
    expect(hist.past).toHaveLength(0);

    for (let i = 1; i <= 55; i += 1) {
      hist = pushPowerGradeHistory(hist, {
        ...snapA,
        name: `案${i}`,
        exposure: Number((-2 + i * 0.05).toFixed(2)),
      });
    }
    expect(hist.past.length).toBeLessThanOrEqual(MAX_POWER_GRADE_HISTORY);

    const head = hist.present;
    hist = undoPowerGradeHistory(hist);
    expect(hist.future).toHaveLength(1);
    const undone = hist.present;
    hist = redoPowerGradeHistory(hist);
    expect(hist.present).toEqual(head);
    hist = undoPowerGradeHistory(hist);
    expect(hist.present).toEqual(undone);
    hist = pushPowerGradeHistory(hist, { ...snapB, exposure: 2 });
    expect(hist.future).toHaveLength(0);
  });

  it("S3: 3形式書出（MD / BOM+数式防御CSV / 0件ガードJSON）・リークゼロ・重複3方針とサニタイズ", () => {
    expect(formatPowerGradesJsonPack([]).ok).toBe(false);

    const custom = makeCustomStill("pg_custom_secret_01", "=SUM(1,2)朝活", 0.6);
    const stills = [...BUILTIN_POWER_GRADES, custom];

    const md = formatPowerGradesMarkdown({
      stills,
      customOnly: [custom],
      favoriteIds: [custom.id],
    });
    expect(md).toContain("パワーグレード カラー設計表");
    expect(findPowerGradeSensitiveLeaks(md)).toEqual([]);

    const csv = formatPowerGradesCsv({ stills, customOnly: [custom], favoriteIds: [custom.id] });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,2)朝活"');
    expect(findPowerGradeSensitiveLeaks(csv)).toEqual([]);

    const jsonRes = formatPowerGradesJsonPack([custom], [custom.id]);
    expect(jsonRes.ok).toBe(true);
    if (!jsonRes.ok) return;
    expect(findPowerGradeSensitiveLeaks(jsonRes.text)).toEqual([]);

    expect(planPowerGradesPackImport("{bad", stills, "skip").ok).toBe(false);
    expect(
      planPowerGradesPackImport(JSON.stringify({ format: "unknown", stills: [] }), stills, "skip")
        .ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      format: POWER_GRADE_PACK_FORMAT,
      version: 1,
      stills: [
        {
          name: "=SUM(1,2)朝活\u0000",
          category: "invalid_cat",
          exposure: 99,
          contrast: Number.NaN,
          saturation: -5,
          lutIntensity: 3,
        },
        {
          name: BUILTIN_POWER_GRADES[0].name,
          category: "cinema",
          exposure: 0.2,
        },
      ],
    });

    const skipRes = planPowerGradesPackImport(incoming, stills, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.builtinProtectedCount).toBe(1);
    expect(skipRes.sanitizedCount).toBeGreaterThanOrEqual(4);

    const owRes = planPowerGradesPackImport(incoming, stills, "overwrite");
    expect(owRes.ok).toBe(true);
    expect(owRes.overwrittenCount).toBe(1);
    expect(owRes.items[0].exposure).toBe(4);
    expect(owRes.items[0].lutIntensity).toBe(1);
    expect(owRes.items[0].category).toBe("custom");

    const rnRes = planPowerGradesPackImport(incoming, stills, "rename");
    expect(rnRes.ok).toBe(true);
    expect(rnRes.renamedCount).toBe(1);
    expect(rnRes.items[0].name).toContain("(取込)");
  });

  it("S4: SSR 安全・10px以上・text-muted撤去・固定hex撤去・閉時の重複時0件", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;
    let html = "";
    try {
      html = renderToStaticMarkup(
        createElement(PowerGradesGalleryPanel, {
          selectedClip: null,
          trackLabel: "V1",
          trackClipCount: 2,
          stills: BUILTIN_POWER_GRADES,
          pasteMask: DEFAULT_GRADE_PASTE_MASK,
          onGrabStill: () => {},
          onBatchApplyCurrentToTrack: () => {},
          onApplyStill: () => {},
          onApplyStillToTrack: () => {},
          onDuplicateStill: () => {},
          onDeleteStill: () => {},
          onImportJsonText: () => ({ ok: true }),
        }),
      );
    } finally {
      if (prevWindow !== undefined) {
        Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
      }
    }

    expect(html).toContain("powergrades-undo-btn");
    expect(html).toContain("powergrades-ab-diff-badge");
    expect(html).toContain("powergrades-search-input");
    expect(html).not.toContain("重複時");

    const src = readFileSync(
      resolve(process.cwd(), "src/features/timeline/PowerGradesGalleryPanel.tsx"),
      "utf-8",
    );
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toContain("#0f1013");
    expect(src).not.toContain("#f87171");
    expect(src).not.toContain("border-black/25");
    expect(src).not.toContain("--tone-red-");
    expect(src).toContain("--btn-danger-bg");
    expect(src).toContain("--btn-danger-border");
    expect(src).toContain("--btn-danger-fg");
  });
});
