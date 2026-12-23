import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { DepthCameraPanel } from "../features/timeline/DepthCameraPanel";
import {
  cloneBuiltInDepthPresets,
  computeDepthSnapshotDiff,
  createCustomDepthPreset,
  createDepthHistory,
  DEPTH_CAMERA_PACK_SCHEMA,
  DEPTH_CAMERA_PACK_VERSION,
  DEPTH_CAMERA_PRESETS_STORAGE_KEY,
  type DepthCameraInlineSnapshot,
  type DepthStorageLike,
  deleteDepthPreset,
  exportDepthCsv,
  exportDepthJson,
  exportDepthMarkdown,
  filterDepthPresets,
  importDepthJson,
  loadDepthPresets,
  MAX_DEPTH_HISTORY,
  pushDepthHistory,
  redoDepthHistory,
  saveDepthPresets,
  toggleDepthFavorite,
  undoDepthHistory,
} from "../features/timeline/depthCameraInlinePresetStore";

const ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(): DepthStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function makeSnapshot(overrides?: Partial<DepthCameraInlineSnapshot>): DepthCameraInlineSnapshot {
  return {
    enabled: true,
    activePlaneCount: 2,
    selectedClipLabel: "主役カット",
    selectedPlaneEnabled: true,
    selectedRole: "subject",
    selectedDepthZ: 0,
    focusDistance: 0,
    ...overrides,
  };
}

describe("Issue #1131: 多層カメラ・ピント移動欄の奥行きレシピ・2案比較・履歴・3形式共有", () => {
  it("シナリオ 1: hover統一・text-muted 撤去・未定義 CSS 変数 0・非有限防御維持・SSR 描画確認", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/DepthCameraPanel.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");

    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(src).not.toContain("text-white");
    expect(src).not.toMatch(/(?:bg|text|border|fill|stroke)-\[#[0-9a-fA-F]{3,8}\]/);
    expect(src).toContain("enabled:hover:brightness-110");
    expect(src).toContain("Number.isFinite(evaluated.focusDistance)");
    expect(src).toContain("Number.isFinite(selectedDepthZ)");
    expect(src).toContain("奥行き未定");

    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(src.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);

    const studio = {
      playheadMs: 0,
      timeline: { width: 1280, height: 720, tracks: [] },
    } as unknown as StudioStateController;

    const html = renderToStaticMarkup(
      createElement(DepthCameraPanel, { studio, selectedClip: null }),
    );
    expect(html).toContain('data-testid="pro-depth-camera-section"');
    expect(html).toContain('data-testid="depth-camera-ops-bar"');
    expect(html).toContain('data-testid="depth-camera-ab-bar"');
    expect(html).not.toContain("depth-camera-duplicate-policy-row");
  });

  it("シナリオ 2: 独自奥行きレシピ保存・空名防御・既定保護・★先頭固定・検索・永続化と破損復旧", () => {
    const builtIns = cloneBuiltInDepthPresets();
    expect(builtIns).toHaveLength(4);
    expect(deleteDepthPreset(builtIns, builtIns[0].id).ok).toBe(false);
    expect(
      createCustomDepthPreset({
        name: "   ",
        snapshot: makeSnapshot(),
        existingPresets: builtIns,
      }).ok,
    ).toBe(false);

    const created = createCustomDepthPreset({
      name: "対談ボケ /home/user/ep1.mp4",
      note: "clip_secret_01 の浅いピント",
      snapshot: makeSnapshot({ selectedDepthZ: 1.6, focusDistance: 1.6 }),
      existingPresets: builtIns,
      nowIso: "2026-12-23T13:45:00.000Z",
    });
    expect(created.ok).toBe(true);
    const customPreset = created.preset;
    if (!customPreset) throw new Error("expected custom preset");
    expect(customPreset.name).not.toContain("/home/user");
    expect(customPreset.note).not.toContain("clip_secret_01");

    let list = [...builtIns, customPreset];
    list = toggleDepthFavorite(list, customPreset.id);
    expect(filterDepthPresets(list, "")[0].id).toBe(customPreset.id);
    expect(filterDepthPresets(list, "遠景")).toHaveLength(1);

    const storage = createMemoryStorage();
    expect(saveDepthPresets(list, storage)).toBe(true);
    const restored = loadDepthPresets(storage);
    expect(restored.recoveredFromCorruption).toBe(false);
    expect(restored.presets.some((p) => p.id === customPreset.id && p.favorite)).toBe(true);

    storage.setItem(DEPTH_CAMERA_PRESETS_STORAGE_KEY, "{broken");
    const recovered = loadDepthPresets(storage);
    expect(recovered.recoveredFromCorruption).toBe(true);
    expect(recovered.presets).toHaveLength(4);
    expect(deleteDepthPreset(list, customPreset.id).ok).toBe(true);
  });

  it("シナリオ 3: 専用履歴（50 段階上限・Undo/Redo）と 2 案（A/B）奥行き配置比較", () => {
    let history = createDepthHistory(makeSnapshot({ selectedDepthZ: 0 }));
    for (let i = 1; i <= 55; i += 1) {
      history = pushDepthHistory(
        history,
        makeSnapshot({ selectedDepthZ: i * 0.5, activePlaneCount: i % 4 }),
      );
    }
    expect(history.entries).toHaveLength(MAX_DEPTH_HISTORY);
    const undone = undoDepthHistory(history);
    expect(undone.snapshot?.selectedDepthZ).toBe(27);
    expect(redoDepthHistory(undone.history).snapshot?.selectedDepthZ).toBe(27.5);
    expect(undoDepthHistory(createDepthHistory(makeSnapshot())).snapshot).toBeNull();

    const diff = computeDepthSnapshotDiff(
      makeSnapshot({
        enabled: false,
        activePlaneCount: 0,
        selectedDepthZ: null,
        focusDistance: null,
      }),
      makeSnapshot({
        enabled: true,
        activePlaneCount: 2,
        selectedDepthZ: -3.0,
        focusDistance: -3.0,
      }),
    );
    expect(diff.count).toBe(4);
  });

  it("シナリオ 4: 3 形式共有（MD/BOM+数式防御CSV/0件ガードJSON・非露出）と重複3方針・非有限/範囲外補正取込", () => {
    const builtIns = cloneBuiltInDepthPresets();
    expect(exportDepthJson(builtIns).ok).toBe(false);

    const snapshot = makeSnapshot({
      selectedClipLabel: "=SUM(1,2) clip_abc123 /home/dev/a.mp4",
      selectedDepthZ: 1.6,
      focusDistance: 1.6,
    });
    const created = createCustomDepthPreset({
      name: "=HYPERLINK(1) パン送り",
      note: "C:/secret/proj_999.shitateya",
      snapshot,
      existingPresets: builtIns,
      nowIso: "2026-12-23T13:50:00.000Z",
    });
    const customPreset = created.preset;
    if (!customPreset) throw new Error("expected custom preset");
    const list = [...builtIns, customPreset];

    const md = exportDepthMarkdown(snapshot, list);
    const csv = exportDepthCsv(snapshot, list);
    const json = exportDepthJson(list, "2026-12-23T13:50:00.000Z");

    for (const content of [md.content, csv.content, json.content]) {
      expect(content).not.toContain("clip_abc123");
      expect(content).not.toContain("proj_999");
      expect(content).not.toContain("/home/dev");
      expect(content).not.toContain("C:/secret");
    }
    expect(csv.content.charCodeAt(0)).toBe(0xfeff);
    expect(csv.content).toContain("\"'=HYPERLINK(1)");

    expect(importDepthJson("{bad", list, "skip").ok).toBe(false);
    const dirtyPack = JSON.stringify({
      schema: DEPTH_CAMERA_PACK_SCHEMA,
      version: DEPTH_CAMERA_PACK_VERSION,
      exportedAt: "2026-12-23T13:55:00.000Z",
      presets: [
        {
          name: customPreset.name,
          note: "更新",
          category: "ボケ",
          enabled: true,
          role: "invalid",
          depthZ: 999,
          focusDistance: Number.NaN,
        },
        {
          name: "前景ボケ強調",
          note: "既定保護",
          category: "ボケ",
          enabled: true,
          role: "foreground",
          depthZ: -200,
          focusDistance: -200,
        },
      ],
    });

    const skipRes = importDepthJson(dirtyPack, list, "skip");
    expect(skipRes.ok).toBe(false);
    expect(skipRes.skippedCount).toBe(2);

    const overwriteRes = importDepthJson(dirtyPack, list, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1); // 既定は上書きせず別名保存で保護
    const updated = overwriteRes.presets.find((p) => p.id === customPreset.id);
    if (!updated) throw new Error("expected updated preset");
    expect(updated.depthZ).toBe(50);
    expect(updated.focusDistance).toBe(50);
    expect(updated.role).toBe("subject");

    const renameRes = importDepthJson(dirtyPack, list, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.addedCount).toBe(2);
    expect(renameRes.sanitizedCount).toBeGreaterThanOrEqual(2);
  });
});
