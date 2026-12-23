import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_QUEUE_POLICIES,
  compareQueueSlots,
  deleteCustomQueuePolicy,
  exportQueuePolicyPackJson,
  filterAndSortQueuePolicies,
  hasPolicyLeak,
  importQueuePolicyPackJson,
  loadQueuePolicies,
  neutralizeQueueCsv,
  QUEUE_POLICY_PACK_SCHEMA,
  QUEUE_POLICY_PACK_VERSION,
  sanitizeCsvFormulaCell,
  sanitizePolicyConfig,
  saveCustomQueuePolicy,
  saveQueuePolicies,
  toggleQueuePolicyFavorite,
} from "../features/topbar/renderQueuePolicyStore";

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
      map.set(key, value);
    },
  };
}

describe("Issue #1144: レンダーキューの運用方針管理・2案比較・共有強化と視認性改善", () => {
  it("シナリオ1: 裸hover・text-muted 9箇所全撤去・単一ラベル「方針重複時の扱い」確認", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/features/topbar/RenderQueuePanel.tsx"),
      "utf8",
    );
    expect(src).not.toContain("--text-muted");
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect((src.match(/方針重複時の扱い/g) ?? []).length).toBe(1);
    expect(src).toContain("neutralizeQueueCsv");
  });

  it("シナリオ2: 既定運用方針3件保護、独自方針の保存・★先頭固定・検索・永続化・削除・破損復旧", () => {
    const storage = createMemoryStorage();
    const initial = loadQueuePolicies("rq-1144", storage);
    expect(initial).toHaveLength(3);
    expect(deleteCustomQueuePolicy(initial, BUILTIN_QUEUE_POLICIES[0].id).deleted).toBe(false);
    expect(
      saveCustomQueuePolicy(initial, {
        name: "   ",
        config: sanitizePolicyConfig({}),
      }).saved,
    ).toBeNull();

    const saved = saveCustomQueuePolicy(initial, {
      name: "春納品 job_secret99",
      memo: "参考 /home/dev/out.mp4",
      config: sanitizePolicyConfig({
        namingTemplate: "{project}_spring_{seq}",
        statusFilter: "invalid_status",
        presetIds: ["youtube_1080p", "unknown_preset"],
      }),
    });
    const created = saved.saved;
    expect(created).not.toBeNull();
    if (!created) throw new Error("created must exist");
    expect(hasPolicyLeak(created.name)).toBe(false);
    expect(hasPolicyLeak(created.memo)).toBe(false);
    expect(created.config.statusFilter).toBe("all");
    expect(created.config.presetIds).toEqual(["youtube_1080p"]);

    const fav = toggleQueuePolicyFavorite(saved.policies, created.id);
    saveQueuePolicies(fav, "rq-1144", storage);
    const reloaded = loadQueuePolicies("rq-1144", storage);
    expect(filterAndSortQueuePolicies(reloaded, "")[0].id).toBe(created.id);
    expect(filterAndSortQueuePolicies(reloaded, "春納品")).toHaveLength(1);
    expect(deleteCustomQueuePolicy(reloaded, created.id).deleted).toBe(true);

    storage.setItem("rq-corrupt", "{bad json");
    expect(loadQueuePolicies("rq-corrupt", storage)).toHaveLength(3);
  });

  it("シナリオ3: 2案 A/B キュー構成比較（件数差・容量差・命名規則差・絞込差・構成差）", () => {
    const diff = compareQueueSlots(
      {
        config: BUILTIN_QUEUE_POLICIES[0].config,
        jobCount: 3,
        estimatedBytes: 120 * 1024 * 1024,
        capturedAt: "22:40",
      },
      {
        config: BUILTIN_QUEUE_POLICIES[1].config,
        jobCount: 1,
        estimatedBytes: 18 * 1024 * 1024,
        capturedAt: "22:41",
      },
    );
    expect(diff.diffCount).toBe(5);
    expect(diff.items.map((i) => i.label)).toEqual([
      "ジョブ件数",
      "見積もり容量",
      "命名規則",
      "状態絞込",
      "対象構成",
    ]);
  });

  it("シナリオ4: CSV BOM+数式防御・0件警告JSON・重複3方針・既定保護", () => {
    expect(sanitizeCsvFormulaCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    const safeCsv = neutralizeQueueCsv("\uFEFF番号,出力名\r\n1,\"=HYPERLINK('x')\"");
    expect(safeCsv.startsWith("\uFEFF")).toBe(true);
    expect(safeCsv).toContain("'=HYPERLINK('x')");

    const base = loadQueuePolicies("rq-empty", createMemoryStorage());
    const emptyPack = exportQueuePolicyPackJson(base);
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(JSON.parse(emptyPack.json).schema).toBe(QUEUE_POLICY_PACK_SCHEMA);
    expect(JSON.parse(emptyPack.json).version).toBe(QUEUE_POLICY_PACK_VERSION);

    expect(importQueuePolicyPackJson("{bad", base, "skip").ok).toBe(false);

    const packJson = JSON.stringify({
      schema: QUEUE_POLICY_PACK_SCHEMA,
      version: QUEUE_POLICY_PACK_VERSION,
      exportedAt: "2026-12-23T00:00:00.000Z",
      policies: [
        {
          name: "広告フル納品",
          memo: "既定保護",
          favorite: true,
          config: { namingTemplate: "x", statusFilter: "failed", presetIds: ["thumbnail_png"] },
        },
        {
          name: "SNS展開 proj_secret",
          memo: "パス /Users/dev/a.json",
          favorite: true,
          config: {
            namingTemplate: "{project}_sns_{seq}",
            statusFilter: "queued",
            presetIds: ["tiktok_shorts_9x16"],
          },
        },
      ],
    });
    const skipRes = importQueuePolicyPackJson(packJson, base, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.imported).toBe(1);
    expect(skipRes.skipped).toBe(1);

    const overwriteRes = importQueuePolicyPackJson(packJson, skipRes.policies, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.renamed).toBe(1);
    expect(
      overwriteRes.policies.find((p) => p.id === BUILTIN_QUEUE_POLICIES[0].id)?.config.statusFilter,
    ).toBe("all");

    const renameRes = importQueuePolicyPackJson(packJson, skipRes.policies, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(2);
  });
});
