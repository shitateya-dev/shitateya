import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BoneDeformEvalPanel } from "../features/photo/BoneDeformEvalPanel";
import {
  BONE_DEFORM_INLINE_PACK_SCHEMA,
  BONE_DEFORM_INLINE_PRESETS_STORAGE_KEY,
  BONE_DEFORM_MAX_HISTORY,
  type BoneInlineSnapshot,
  cloneBuiltInBonePresets,
  countBoneComparisonDiffs,
  createCustomBonePreset,
  createInitialBoneHistory,
  deleteBonePreset,
  describeBoneComparisonDiff,
  filterBonePresets,
  formatBoneEvalCsv,
  formatBoneEvalJson,
  formatBoneEvalMarkdown,
  importBoneInlinePack,
  loadBoneInlinePresets,
  pushBoneHistory,
  redoBoneHistory,
  saveBoneInlinePresets,
  toggleFavoriteBonePreset,
  undoBoneHistory,
} from "../features/photo/boneDeformInlinePresetStore";

const ROOT = path.resolve(__dirname, "../..");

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

function makeSnapshot(overrides: Partial<BoneInlineSnapshot> = {}): BoneInlineSnapshot {
  return {
    method: "weighted_mesh",
    motionPreset: "bend",
    verdictLabel: "採用推奨",
    timeReductionPercent: 32,
    totalMinutes: 48,
    actualReuseCount: 5,
    baseArtworkMatchPercent: 100,
    costumeMismatchCount: 0,
    ...overrides,
  };
}

describe("Issue #1145: 切り絵ボーン・メッシュ変形評価インライン欄シナリオ", () => {
  it("シナリオ 1: テーマ整合・高コントラスト無効状態・disabled:opacity ゼロ・既存契約維持", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/features/photo/BoneDeformEvalPanel.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");

    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/disabled:opacity-\d+/);
    expect(src).not.toContain("text-white");
    expect(src).not.toMatch(/(?:bg|text|border|fill|stroke)-\[#[0-9a-fA-F]{3,8}\]/);

    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(src.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);

    const enabledHtml = renderToStaticMarkup(
      createElement(BoneDeformEvalPanel, { projectId: "proj-1145", disabled: false }),
    );
    expect(enabledHtml).toContain('data-testid="bone-deform-eval-panel"');
    expect(enabledHtml).toContain('data-testid="bone-panel-safety-notice"');
    expect(enabledHtml).toContain('data-testid="bone-open-studio-btn"');
    expect(enabledHtml).toContain('data-testid="bone-panel-preview-canvas"');
    expect(enabledHtml).toContain('data-testid="bone-inline-ops-bar"');
    expect(enabledHtml).toContain('data-testid="bone-inline-ab-bar"');
    expect(enabledHtml).not.toContain("bone-inline-duplicate-policy-row");
    expect(enabledHtml).not.toContain("disabled:opacity-");

    const disabledHtml = renderToStaticMarkup(
      createElement(BoneDeformEvalPanel, { projectId: "proj-1145", disabled: true }),
    );
    expect(disabledHtml).not.toContain("disabled:opacity-");
    expect(disabledHtml).toContain("select-bg-disabled");
  });

  it("シナリオ 2: 独自検証基準保存・空名拒否・既定3種保護・★先頭固定・検索・破損復旧", () => {
    const builtIns = cloneBuiltInBonePresets();
    expect(builtIns).toHaveLength(3);
    expect(deleteBonePreset(builtIns, builtIns[0].id).ok).toBe(false);
    expect(
      createCustomBonePreset({
        name: "   ",
        method: "weighted_mesh",
        motionPreset: "bend",
        existingPresets: builtIns,
      }).ok,
    ).toBe(false);

    const created = createCustomBonePreset({
      name: "肩関節テスト /home/user/rig.psd",
      note: "pose_secret_01 の肘つぶれ点検",
      method: "weighted_mesh",
      motionPreset: "bend",
      existingPresets: builtIns,
      nowIso: "2026-12-23T14:00:00.000Z",
    });
    expect(created.ok).toBe(true);
    const customPreset = created.preset;
    if (!customPreset) throw new Error("expected custom preset");
    expect(customPreset.name).not.toContain("/home/user");
    expect(customPreset.note).not.toContain("pose_secret_01");

    const starred = toggleFavoriteBonePreset(created.presets, builtIns[2].id);
    expect(starred[0].id).toBe(builtIns[2].id);
    expect(starred[0].favorite).toBe(true);

    const filtered = filterBonePresets(starred, "肩関節");
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe(customPreset.id);

    const storage = createMemoryStorage();
    expect(saveBoneInlinePresets(starred, storage)).toBe(true);
    const loaded = loadBoneInlinePresets(storage);
    expect(loaded.recovered).toBe(false);
    expect(loaded.presets).toHaveLength(4);
    expect(loaded.presets[0].id).toBe(builtIns[2].id);

    storage.setItem(BONE_DEFORM_INLINE_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadBoneInlinePresets(storage);
    expect(recovered.recovered).toBe(true);
    expect(recovered.presets).toHaveLength(3);

    const deleted = deleteBonePreset(loaded.presets, customPreset.id);
    expect(deleted.ok).toBe(true);
    expect(deleted.presets).toHaveLength(3);
  });

  it("シナリオ 3: 専用 Undo/Redo（最大50ステップ）＆ 2案 A/B 比較差分", () => {
    let history = createInitialBoneHistory("parent_child", "rest");
    for (let i = 1; i <= 55; i++) {
      history = pushBoneHistory(
        history,
        i % 2 === 0 ? "weighted_mesh" : "bone",
        i % 3 === 0 ? "bend" : "extend",
      );
    }
    expect(history.entries).toHaveLength(BONE_DEFORM_MAX_HISTORY);
    expect(history.index).toBe(BONE_DEFORM_MAX_HISTORY - 1);

    const currentEntry = history.entries[history.index];
    const undone = undoBoneHistory(history);
    expect(undone.index).toBe(history.index - 1);
    const redone = redoBoneHistory(undone);
    expect(redone.index).toBe(history.index);
    expect(redone.entries[redone.index]).toEqual(currentEntry);

    const slotA = makeSnapshot({
      method: "parent_child",
      motionPreset: "rest",
      verdictLabel: "条件付き採用",
      timeReductionPercent: 10,
    });
    const slotB = makeSnapshot({
      method: "weighted_mesh",
      motionPreset: "bend",
      verdictLabel: "採用推奨",
      timeReductionPercent: 35,
    });
    expect(countBoneComparisonDiffs(slotA, slotB)).toBe(4);
    expect(describeBoneComparisonDiff(slotA, slotB)).toContain("削減率差: +25%");
    expect(countBoneComparisonDiffs(slotA, slotA)).toBe(0);
  });

  it("シナリオ 4: 3形式共有（MD/CSV BOM+数式防御/0件ガードJSON）＆重複3方針安全取込", () => {
    const builtIns = cloneBuiltInBonePresets();
    const snapshot = makeSnapshot();

    // 独自0件時の JSON 書き出しガード
    expect(formatBoneEvalJson(snapshot, builtIns)).toBe("");

    const created = createCustomBonePreset({
      name: "=SUM(1,1) 危険式基準",
      note: "+HYPERLINK('http://x')",
      method: "bone",
      motionPreset: "extend",
      existingPresets: builtIns,
      nowIso: "2026-12-23T14:05:00.000Z",
    });
    expect(created.ok).toBe(true);

    const md = formatBoneEvalMarkdown(snapshot, created.presets);
    expect(md).toContain("# 変形方式評価レポート");
    expect(md).toContain("実再利用: 5回");
    expect(md).toContain("元絵保護: 100%");
    expect(md).toContain("衣装取り違え: 0件");

    const csv = formatBoneEvalCsv(snapshot, created.presets);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,1)");
    expect(csv).toContain("'+HYPERLINK");

    const jsonText = formatBoneEvalJson(snapshot, created.presets, "2026-12-23T14:06:00.000Z");
    expect(jsonText).toContain(BONE_DEFORM_INLINE_PACK_SCHEMA);
    expect(jsonText).not.toMatch(/"id"\s*:/);
    expect(jsonText).not.toContain("/home/");

    // 破損 JSON / 空 / 未対応スキーマ拒否
    expect(
      importBoneInlinePack({ rawJson: "{bad", existingPresets: builtIns, policy: "skip" }).ok,
    ).toBe(false);
    expect(
      importBoneInlinePack({ rawJson: "", existingPresets: builtIns, policy: "skip" }).ok,
    ).toBe(false);
    expect(
      importBoneInlinePack({
        rawJson: JSON.stringify({ schema: "unknown", presets: [] }),
        existingPresets: builtIns,
        policy: "skip",
      }).ok,
    ).toBe(false);

    // 重複3方針 & 未対応方式/動作 ID サニタイズ
    const pack = JSON.stringify({
      schema: BONE_DEFORM_INLINE_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          name: "=SUM(1,1) 危険式基準",
          note: "更新メモ",
          favorite: true,
          method: "invalid_method",
          motionPreset: "invalid_motion",
        },
      ],
    });
    const skipRes = importBoneInlinePack({
      rawJson: pack,
      existingPresets: created.presets,
      policy: "skip",
    });
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(1);
    expect(skipRes.sanitizedCount).toBe(2);

    const renameRes = importBoneInlinePack({
      rawJson: pack,
      existingPresets: created.presets,
      policy: "rename",
    });
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.presets.some((p) => p.name.includes("(2)"))).toBe(true);

    const overwriteRes = importBoneInlinePack({
      rawJson: pack,
      existingPresets: created.presets,
      policy: "overwrite",
    });
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.updatedCount).toBe(1);
    expect(overwriteRes.presets.find((p) => p.note === "更新メモ")?.method).toBe("weighted_mesh");
  });
});
