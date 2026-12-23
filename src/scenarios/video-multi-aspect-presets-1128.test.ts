import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VideoMultiAspectSection } from "../features/topbar/VideoMultiAspectSection";
import {
  BUILT_IN_MULTI_ASPECT_PLANS,
  computeMultiAspectDiff,
  createMultiAspectCustomPlan,
  createMultiAspectHistory,
  escapeCsvFormulaCell,
  filterMultiAspectPlans,
  formatMultiAspectPackJson,
  formatMultiAspectPlanCsv,
  formatMultiAspectPlanMarkdown,
  importMultiAspectPackJson,
  loadMultiAspectCustomPlans,
  MULTI_ASPECT_HISTORY_MAX,
  MULTI_ASPECT_PLAN_PACK_SCHEMA,
  MULTI_ASPECT_PLANS_STORAGE_KEY,
  pushMultiAspectHistory,
  redoMultiAspectHistory,
  removeMultiAspectCustomPlan,
  saveMultiAspectCustomPlans,
  toggleMultiAspectPlanFavorite,
  undoMultiAspectHistory,
} from "../features/topbar/videoMultiAspectPlanStore";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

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

describe("Issue #1128: 複数縦横比一括書き出し欄 視認性統一・展開プラン・履歴・A/B比較・3形式共有シナリオ", () => {
  it("シナリオ 1: 極小文字・text-muted・裸ホバー・低透過無効を撤去し、閉状態で「重複時の扱い:」を露出しない", () => {
    const html = renderToStaticMarkup(
      createElement(VideoMultiAspectSection, {
        baseFileName: "campaign.mp4",
        projectWidth: 1920,
        projectHeight: 1080,
        onExportVariants: async () => null,
      }),
    );

    expect(html).toContain('data-testid="video-multiaspect-section"');
    expect(html).toContain("16:9 / 9:16 / 1:1 / 4:5");
    expect(html).not.toContain("重複時の扱い:");

    const src = readRepoFile("src/features/topbar/VideoMultiAspectSection.tsx");
    const themeCss = readRepoFile("src/styles/theme.css");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);
    const usedVars = src.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
    expect(usedVars.map((m) => m.slice(4, -1)).filter((n) => !definedVars.has(n))).toEqual([]);
    expect(src).not.toMatch(/text-\[(?:[0-9]|9(?:\.[0-9]+)?)px\]/);
    expect(src).not.toContain("var(--text-muted)");
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect(src).toContain("enabled:hover:brightness-110");
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).toContain("text-[var(--accent-on-solid)]");
    expect(src).not.toContain("text-white");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("シナリオ 2: 独自展開プラン管理（保存・サニタイズ・検索・★先頭固定・既定保護・破損復旧）", () => {
    const storage = createMemoryStorage();

    expect(
      createMultiAspectCustomPlan(
        {
          label: "全媒体フル展開",
          selectedIds: ["youtube_16_9"],
          reframeMode: "blur_fill",
          subtitleSafeReflow: true,
        },
        [],
      ).ok,
    ).toBe(false);

    const r1 = createMultiAspectCustomPlan(
      {
        label: "新商品\u0000告知",
        memo: "参照 /Users/alice/campaign.mp4 用",
        selectedIds: ["youtube_16_9", "shorts_9_16"],
        reframeMode: "blur_fill",
        subtitleSafeReflow: true,
      },
      [],
      1000,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.plan.label).toBe("新商品告知");
    expect(r1.plan.memo).not.toContain("/Users/alice");
    expect(r1.plan.memo).toContain("[path]");

    const r2 = createMultiAspectCustomPlan(
      {
        label: "リール特化",
        memo: "縦型集中配信",
        selectedIds: ["shorts_9_16"],
        reframeMode: "cover_crop",
        subtitleSafeReflow: true,
      },
      r1.nextCustomPlans,
      2000,
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    expect(
      filterMultiAspectPlans([...BUILT_IN_MULTI_ASPECT_PLANS, ...r2.nextCustomPlans], "1本").map(
        (p) => p.label,
      ),
    ).toEqual(["リール特化"]);

    const starred = toggleMultiAspectPlanFavorite(r2.nextCustomPlans, r2.plan.id);
    expect(starred[0].label).toBe("リール特化");
    saveMultiAspectCustomPlans(starred, storage);
    const reloaded = loadMultiAspectCustomPlans(storage);
    expect(reloaded.storageCorrupt).toBe(false);
    expect(reloaded.plans.map((p) => p.label)).toEqual(["リール特化", "新商品告知"]);

    storage.setItem(
      MULTI_ASPECT_PLANS_STORAGE_KEY,
      JSON.stringify([
        { id: "ok_1", label: "正常復旧", selectedIds: ["youtube_16_9"], reframeMode: "blur_fill" },
        {
          id: "bad_target",
          label: "未対応比率",
          selectedIds: ["unknown_21_9"],
          reframeMode: "blur_fill",
        },
        {
          id: "bad_mode",
          label: "不正収め方",
          selectedIds: ["youtube_16_9"],
          reframeMode: "stretch",
        },
        {
          id: "builtin_all_media",
          label: "既定衝突",
          selectedIds: ["youtube_16_9"],
          reframeMode: "blur_fill",
        },
      ]),
    );
    const recovered = loadMultiAspectCustomPlans(storage);
    expect(recovered.recoveredCorruptCount).toBe(3);
    expect(recovered.plans.map((p) => p.label)).toEqual(["正常復旧"]);

    storage.setItem(MULTI_ASPECT_PLANS_STORAGE_KEY, "{broken");
    expect(loadMultiAspectCustomPlans(storage).storageCorrupt).toBe(true);

    expect(removeMultiAspectCustomPlan(starred, "builtin_vertical_focus")).toHaveLength(2);
    expect(removeMultiAspectCustomPlan(starred, r1.plan.id)).toHaveLength(1);
  });

  it("シナリオ 3: Undo/Redo 最大 50 手・重複抑止・A/B 差分と本数差", () => {
    const base = {
      selectedIds: ["youtube_16_9"] as const,
      reframeMode: "blur_fill" as const,
      subtitleSafeReflow: true,
    };
    let history = createMultiAspectHistory(base);
    history = pushMultiAspectHistory(history, { ...base, selectedIds: [...base.selectedIds] });
    expect(history.entries).toHaveLength(1);

    for (let i = 1; i <= 55; i += 1) {
      history = pushMultiAspectHistory(history, {
        selectedIds: i % 2 === 0 ? ["youtube_16_9", "shorts_9_16"] : ["sns_square_1_1"],
        reframeMode: i % 3 === 0 ? "cover_crop" : "blur_fill",
        subtitleSafeReflow: i % 2 === 0,
      });
    }
    expect(history.entries).toHaveLength(MULTI_ASPECT_HISTORY_MAX);
    const curLen = history.entries[history.index].selectedIds.length;
    history = undoMultiAspectHistory(history);
    expect(history.entries[history.index].selectedIds.length).not.toBe(curLen);
    history = redoMultiAspectHistory(history);
    expect(history.entries[history.index].selectedIds.length).toBe(curLen);

    const diff = computeMultiAspectDiff(base, {
      selectedIds: ["youtube_16_9", "shorts_9_16", "sns_square_1_1"],
      reframeMode: "cover_crop",
      subtitleSafeReflow: false,
    });
    expect(diff.count).toBe(3);
    expect(diff.variantCountDelta).toBe(2);
  });

  it("シナリオ 4: MD/CSV(BOM+数式防御)/JSON(0件ガード・非露出) と重複 3 方針安全 JSON 取込", () => {
    expect(formatMultiAspectPackJson([]).ok).toBe(false);

    const created = createMultiAspectCustomPlan(
      {
        label: "=SUM(1,1)展開",
        memo: "参照 /home/user/movie.mp4",
        selectedIds: ["youtube_16_9", "shorts_9_16"],
        reframeMode: "blur_fill",
        subtitleSafeReflow: true,
        favorite: true,
      },
      [],
      5000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const cfg = {
      selectedIds: ["youtube_16_9", "shorts_9_16"] as const,
      reframeMode: "blur_fill" as const,
      subtitleSafeReflow: true,
    };

    const md = formatMultiAspectPlanMarkdown("demo", cfg, created.nextCustomPlans);
    expect(md).toContain("# マルチアスペクト展開計画表");
    expect(md).not.toContain(created.plan.id);
    expect(md).not.toContain("/home/user/movie.mp4");

    const csv = formatMultiAspectPlanCsv("demo", cfg, created.nextCustomPlans);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,1)展開"');
    expect(escapeCsvFormulaCell("@mail")).toBe('"\'@mail"');
    expect(csv).not.toContain(created.plan.id);
    expect(csv).not.toContain("/home/user/movie.mp4");

    const exported = formatMultiAspectPackJson(created.nextCustomPlans, "2026-12-23T12:00:00.000Z");
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(MULTI_ASPECT_PLAN_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id":');
    expect(exported.json).not.toContain("/home/user/movie.mp4");

    expect(importMultiAspectPackJson("{bad", created.nextCustomPlans, "skip").ok).toBe(false);

    const incoming = JSON.stringify({
      schema: MULTI_ASPECT_PLAN_PACK_SCHEMA,
      version: 1,
      plans: [
        {
          label: "=SUM(1,1)展開",
          selectedIds: ["shorts_9_16"],
          reframeMode: "cover_crop",
          memo: "更新 /Users/bob/v.mp4",
        },
        { label: "全媒体フル展開", selectedIds: ["youtube_16_9"], reframeMode: "blur_fill" },
        { label: "未対応比率NG", selectedIds: ["invalid_id"], reframeMode: "blur_fill" },
        { label: "不正モードNG", selectedIds: ["youtube_16_9"], reframeMode: "bad_mode" },
        {
          label: "新規展開",
          selectedIds: ["sns_square_1_1"],
          reframeMode: "contain_letterbox",
          memo: "新\u0000規",
        },
      ],
    });

    const skipRes = importMultiAspectPackJson(incoming, created.nextCustomPlans, "skip", 6000);
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 2,
    });
    expect(skipRes.nextCustomPlans.find((p) => p.label === "新規展開")?.memo).toBe("新規");

    const overwriteRes = importMultiAspectPackJson(
      incoming,
      created.nextCustomPlans,
      "overwrite",
      6000,
    );
    expect(overwriteRes.summary).toEqual({
      added: 1,
      overwritten: 1,
      renamed: 0,
      skipped: 1,
      rejected: 2,
    });
    expect(overwriteRes.nextCustomPlans.find((p) => p.label === "=SUM(1,1)展開")?.reframeMode).toBe(
      "cover_crop",
    );

    const renameRes = importMultiAspectPackJson(incoming, created.nextCustomPlans, "rename", 6000);
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 2,
    });
    expect(renameRes.nextCustomPlans.some((p) => p.label === "全媒体フル展開 (2)")).toBe(true);
    expect(renameRes.nextCustomPlans.some((p) => p.label === "=SUM(1,1)展開 (2)")).toBe(true);
  });
});
