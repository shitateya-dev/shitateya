import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIO_AUTOMATION_CURVE_PRESETS,
  buildAudioAutomationPreset,
} from "../features/audio/audioAutomationEngine";
import {
  AUDIO_AUTOMATION_EXPORT_SCHEMA,
  AUDIO_AUTOMATION_EXPORT_VERSION,
  AUDIO_AUTOMATION_HISTORY_LIMIT,
  AUDIO_AUTOMATION_PRESETS_STORAGE_KEY,
  buildAudioAutomationExportPayload,
  CSV_UTF8_BOM,
  countAudioAutomationDiffs,
  createAudioAutomationSnapshot,
  deleteCustomAudioRecipe,
  escapeCsvCell,
  exportAudioAutomationCsv,
  exportAudioAutomationJson,
  exportAudioAutomationMarkdown,
  filterAndSortAudioRecipes,
  importAudioAutomationJson,
  loadAudioAutomationClipboard,
  loadCustomAudioRecipes,
  saveAudioAutomationClipboard,
  saveCustomAudioRecipes,
  toggleFavoriteAudioRecipe,
  upsertCustomAudioRecipe,
} from "../features/audio/audioAutomationPresetsStore";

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
      map.set(key, value);
    },
  };
}

describe("Issue #979 音量オートメーション＆自動ダッキング 実用ツール群", () => {
  it("シナリオ1: SVG固定暗色のテーマ変数化・裸hover:brightness解消・単一ラベル衛生確認", () => {
    const panelPath = resolve(process.cwd(), "src/features/audio/AudioAutomationEnvelopePanel.tsx");
    const source = readFileSync(panelPath, "utf-8");

    expect(source).not.toContain('fill="#13161b"');
    expect(source).not.toContain('stroke="#2d3340"');
    expect(source).not.toContain('fill="var(--meter-well-bg)"');
    expect(source).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(source).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(source).not.toMatch(/disabled:opacity-[0-9]{1,2}\b/);
    expect(source).not.toContain("text-[var(--text-muted)]");

    expect(source.match(/重複時の扱い/g)?.length ?? 0).toBe(1);
    const selectIdx = source.indexOf('data-testid="automation-import-policy-select"');
    expect(selectIdx).toBeGreaterThan(-1);
    expect(source.slice(selectIdx, selectIdx + 240)).not.toContain("aria-label=");
  });

  it("シナリオ2: 独自レシピ保存・永続化・破損復旧・既定4種保護・★先頭固定・検索", () => {
    const storage = createMemoryStorage();
    const baseSnap = createAudioAutomationSnapshot({
      volumeEnabled: true,
      volumePoints: buildAudioAutomationPreset("talk_ducking", 10_000),
      panLane: {
        enabled: false,
        points: [
          { timeMs: 0, value: 0 },
          { timeMs: 10_000, value: 0 },
        ],
      },
      duckingOptions: { duckDepthDb: -14, attackMs: 120, releaseMs: 420, holdMs: 250 },
    });

    // 既定4種カーブ名での保存・削除拒否
    const builtInName = AUDIO_AUTOMATION_CURVE_PRESETS[0].label;
    expect(
      upsertCustomAudioRecipe([], { name: builtInName, note: "上書き試行", snapshot: baseSnap }).ok,
    ).toBe(false);
    expect(deleteCustomAudioRecipe([], builtInName).ok).toBe(false);

    const first = upsertCustomAudioRecipe([], {
      name: "対談BGM控えめ",
      note: "トーク番組の標準下げ幅",
      snapshot: baseSnap,
    });
    expect(first.ok).toBe(true);
    const second = upsertCustomAudioRecipe(first.recipes, {
      name: "CMラスト盛り上げ",
      note: "終盤フェードアップ用",
      snapshot: { ...baseSnap, duckingOptions: { ...baseSnap.duckingOptions, duckDepthDb: -8 } },
    });
    saveCustomAudioRecipes(second.recipes, storage);

    const reloaded = loadCustomAudioRecipes(10_000, storage);
    expect(reloaded.recovered).toBe(false);
    expect(reloaded.recipes).toHaveLength(2);

    const fav = toggleFavoriteAudioRecipe(reloaded.recipes, "対談BGM控えめ");
    const sorted = filterAndSortAudioRecipes(fav.recipes, "");
    expect(sorted[0]?.name).toBe("対談BGM控えめ");
    expect(sorted[0]?.favorite).toBe(true);
    expect(filterAndSortAudioRecipes(sorted, "終盤")).toHaveLength(1);

    storage.setItem(AUDIO_AUTOMATION_PRESETS_STORAGE_KEY, "{broken");
    const recovered = loadCustomAudioRecipes(10_000, storage);
    expect(recovered.recovered).toBe(true);
    expect(recovered.recipes).toEqual([]);
  });

  it("シナリオ3: コピー＆貼付・2案A/B差分・履歴上限50段", () => {
    const storage = createMemoryStorage();
    expect(AUDIO_AUTOMATION_HISTORY_LIMIT).toBe(50);

    const snapA = createAudioAutomationSnapshot({
      volumeEnabled: true,
      volumePoints: [
        { id: "p1", timeMs: 0, gainDb: 0 },
        { id: "p2", timeMs: 10_000, gainDb: -6 },
      ],
      panLane: { enabled: false, points: [{ timeMs: 0, value: 0 }] },
      duckingOptions: { duckDepthDb: -12, attackMs: 100, releaseMs: 400, holdMs: 200 },
    });
    const snapB = {
      ...snapA,
      volumeEnabled: false,
      duckingOptions: { ...snapA.duckingOptions, duckDepthDb: -20, holdMs: 500 },
    };

    expect(countAudioAutomationDiffs(snapA, snapA)).toBe(0);
    expect(countAudioAutomationDiffs(snapA, snapB)).toBe(3);

    saveAudioAutomationClipboard(snapB, storage);
    const pasted = loadAudioAutomationClipboard(10_000, storage);
    expect(pasted).not.toBeNull();
    expect(pasted?.duckingOptions.duckDepthDb).toBe(-20);
  });

  it("シナリオ4: 3形式書出（BOM・数式防御・内部ID/絶対パス非露出）とJSON安全取込（3方針・補正・破損防御）", () => {
    const snap = createAudioAutomationSnapshot({
      volumeEnabled: true,
      volumePoints: [
        { id: "secret_pt_1", timeMs: 0, gainDb: 0 },
        { id: "secret_pt_2", timeMs: 5_000, gainDb: -12 },
      ],
      panLane: {
        enabled: true,
        points: [
          { timeMs: 0, value: -0.5 },
          { timeMs: 5_000, value: 0.5 },
        ],
      },
      duckingOptions: { duckDepthDb: -14, attackMs: 120, releaseMs: 420, holdMs: 250 },
    });
    const customRes = upsertCustomAudioRecipe([], {
      name: "共有テスト",
      note: "=cmd|'/C calc'!A0\u0007 /home/alice/bgm.wav",
      snapshot: snap,
    });
    expect(customRes.ok).toBe(true);

    const payload = buildAudioAutomationExportPayload({
      activeSlotLabel: "案A",
      durationMs: 10_000,
      snapshot: snap,
      customRecipes: customRes.recipes,
      exportedAtIso: "2026-12-23T09:00:00.000Z",
    });

    const md = exportAudioAutomationMarkdown(payload);
    const csv = exportAudioAutomationCsv(payload);
    const json = exportAudioAutomationJson(payload);

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+5")).toBe("'+5");
    expect(escapeCsvCell("-12")).toBe("'-12");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");

    const parsed = JSON.parse(json) as { schema: string; version: number };
    expect(parsed.schema).toBe(AUDIO_AUTOMATION_EXPORT_SCHEMA);
    expect(parsed.version).toBe(AUDIO_AUTOMATION_EXPORT_VERSION);

    const idRegex =
      /"(?:id|key|trackId|clipId|projectId)"|secret_pt_|\/home\/|\/Users\/|C:\\|file:\/\//i;
    for (const out of [md, csv, json]) {
      expect(idRegex.test(out)).toBe(false);
    }

    for (const bad of [
      "",
      "{broken",
      "[]",
      JSON.stringify({ schema: "other", version: 9, recipes: [] }),
    ]) {
      const res = importAudioAutomationJson(bad, customRes.recipes, "overwrite", 10_000);
      expect(res.ok).toBe(false);
      expect(res.recipes).toEqual(customRes.recipes);
    }

    const pack = JSON.stringify({
      schema: AUDIO_AUTOMATION_EXPORT_SCHEMA,
      version: AUDIO_AUTOMATION_EXPORT_VERSION,
      recipes: [
        { name: AUDIO_AUTOMATION_CURVE_PRESETS[0].label, note: "保護試行", snapshot: snap },
        {
          name: "共有テスト",
          note: "範囲外補正確認",
          favorite: true,
          snapshot: {
            volumeEnabled: true,
            volumePoints: [
              { timeMs: -100, gainDb: 99 },
              { timeMs: 999_999, gainDb: -99 },
            ],
            panEnabled: true,
            panPoints: [{ timeMs: 0, value: 9 }],
            duckingOptions: { duckDepthDb: -99, attackMs: 1, releaseMs: 99_999, holdMs: -10 },
          },
        },
      ],
    });

    const skipRes = importAudioAutomationJson(pack, customRes.recipes, "skip", 10_000);
    expect(skipRes.protectedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(2);

    const ovRes = importAudioAutomationJson(pack, customRes.recipes, "overwrite", 10_000);
    expect(ovRes.protectedCount).toBe(1);
    expect(ovRes.overwrittenCount).toBe(1);
    expect(ovRes.adjustedCount).toBeGreaterThanOrEqual(5);
    const updated = ovRes.recipes.find((r) => r.name === "共有テスト");
    expect(updated?.snapshot.duckingOptions.duckDepthDb).toBe(-36);
    expect(updated?.snapshot.volumePoints[0]?.timeMs).toBe(0);

    const renRes = importAudioAutomationJson(pack, customRes.recipes, "rename", 10_000);
    expect(renRes.renamedCount).toBe(2);
    expect(renRes.recipes.length).toBe(customRes.recipes.length + 2);
  });
});
