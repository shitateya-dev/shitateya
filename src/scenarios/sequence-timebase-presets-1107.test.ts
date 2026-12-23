import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SequenceTimebasePopover } from "../features/timeline/SequenceTimebasePopover";
import {
  cloneBuiltInTimebasePresets,
  computeTimebaseSnapshotDiff,
  createCustomTimebasePreset,
  createTimebaseHistory,
  deleteTimebasePreset,
  exportTimebaseCsv,
  exportTimebaseJson,
  exportTimebaseMarkdown,
  filterTimebasePresets,
  importTimebaseJson,
  loadTimebasePresets,
  MAX_TIMEBASE_HISTORY,
  pushTimebaseHistory,
  redoTimebaseHistory,
  type SequenceTimebaseSnapshot,
  saveTimebasePresets,
  TIMEBASE_PACK_SCHEMA,
  TIMEBASE_PACK_VERSION,
  TIMEBASE_PRESETS_STORAGE_KEY,
  type TimebaseStorageLike,
  toggleTimebaseFavorite,
  undoTimebaseHistory,
} from "../features/timeline/sequenceTimebasePresetStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(): TimebaseStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function makeSnapshot(overrides?: Partial<SequenceTimebaseSnapshot>): SequenceTimebaseSnapshot {
  return {
    fpsKey: "29.97",
    fps: 30000 / 1001,
    fpsNum: 30000,
    fpsDen: 1001,
    dropFrameTimecode: true,
    fractionLabel: "30000/1001",
    displayLabel: "29.97 fps (DF)",
    durationTimecode: "00:01:00;00",
    totalFrames: 1798,
    exactDurationSec: 60,
    frameDurationMs: 33.37,
    clipCount: 2,
    mismatchedClipCount: 1,
    clips: [
      { clipLabel: "カット01", sourceFpsLabel: "29.97 fps", matchesSequenceFps: true },
      { clipLabel: "カット02", sourceFpsLabel: "24 fps", matchesSequenceFps: false },
    ],
    ...overrides,
  };
}

function makeTimeline(): TimelineSnapshotDto_Serialize {
  return {
    projectId: "proj_timebase_1107",
    sequenceId: "seq_main",
    sequenceName: "メイン本編",
    fps: 30000 / 1001,
    fpsNum: 30000,
    fpsDen: 1001,
    dropFrameTimecode: true,
    activeMixPreset: "standard",
    duckingRules: [],
    tracks: [],
    totalDurationMs: 21000,
    revision: 1,
  } as unknown as TimelineSnapshotDto_Serialize;
}

describe("Issue #1107: 納品フレームレート・時間基準小窓の案件別基準・2案比較・履歴・3形式共有", () => {
  it("シナリオ 1: text-muted 撤去・未定義 CSS 変数 0・モーダル安全規約維持・SSR 描画確認", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/SequenceTimebasePopover.tsx"),
      "utf-8",
    );
    const themeSrc = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");

    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).toContain("z-[45]");
    expect(src).not.toContain("z-[120]");
    expect(src).toContain("registerModalEscapeHandler");
    expect(src).toContain("onCloseRef");
    expect(src).not.toContain('window.addEventListener("keydown"');
    expect(src).toContain("--btn-danger-fg");

    const definedVars = new Set(Array.from(themeSrc.matchAll(/(--[a-z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(src.matchAll(/var\((--[a-z0-9-]+)\)/g), (m) => m[1]));
    expect(Array.from(usedVars).filter((v) => !definedVars.has(v))).toEqual([]);

    const html = renderToStaticMarkup(
      createElement(SequenceTimebasePopover, { timeline: makeTimeline(), defaultOpen: true }),
    );
    expect(html).toContain('data-testid="sequence-timebase-popover"');
    expect(html).toContain('data-testid="timebase-ops-bar"');
    expect(html).toContain('data-testid="timebase-diff-badge"');
    expect(html).toContain("z-[45]");
    expect(html).not.toContain("timebase-duplicate-policy-row");
  });

  it("シナリオ 2: 独自時間基準の保存・空名防御・既定 6 件削除保護・★先頭固定・検索・永続化と破損復旧", () => {
    const builtIns = cloneBuiltInTimebasePresets();
    expect(builtIns).toHaveLength(6);
    expect(builtIns.every((p) => p.builtIn)).toBe(true);

    // 既定基準は削除不可
    const delBuiltIn = deleteTimebasePreset(builtIns, builtIns[0].id);
    expect(delBuiltIn.ok).toBe(false);
    expect(delBuiltIn.presets).toHaveLength(6);

    // 空名保存拒否
    expect(
      createCustomTimebasePreset({
        name: "   ",
        snapshot: makeSnapshot(),
        existingPresets: builtIns,
      }).ok,
    ).toBe(false);

    // 独自保存（経路・内部IDを無害化）
    const created = createCustomTimebasePreset({
      name: "縦型ショート /home/user/video.mp4",
      note: "proj_abc123 の放送チェック基準",
      snapshot: makeSnapshot(),
      existingPresets: builtIns,
      nowIso: "2026-12-23T13:00:00.000Z",
    });
    expect(created.ok).toBe(true);
    const createdPreset = created.preset;
    if (!createdPreset) throw new Error("expected created preset");
    expect(createdPreset.name).not.toContain("/home/user");
    expect(createdPreset.note).not.toContain("proj_abc123");

    let list = [...builtIns, createdPreset];
    list = toggleTimebaseFavorite(list, createdPreset.id);
    expect(filterTimebasePresets(list, "")[0].id).toBe(createdPreset.id);
    expect(filterTimebasePresets(list, "アニメ")).toHaveLength(1);

    const storage = createMemoryStorage();
    expect(saveTimebasePresets(list, storage)).toBe(true);
    const restored = loadTimebasePresets(storage);
    expect(restored.recoveredFromCorruption).toBe(false);
    expect(restored.presets.some((p) => p.id === createdPreset.id && p.favorite)).toBe(true);

    // 破損データから安全復旧
    storage.setItem(TIMEBASE_PRESETS_STORAGE_KEY, "{broken");
    const recovered = loadTimebasePresets(storage);
    expect(recovered.recoveredFromCorruption).toBe(true);
    expect(recovered.presets).toHaveLength(6);

    // 独自基準は削除可能
    const delCustom = deleteTimebasePreset(list, createdPreset.id);
    expect(delCustom.ok).toBe(true);
    expect(delCustom.presets).toHaveLength(6);
  });

  it("シナリオ 3: 専用履歴（50 段階上限・Undo/Redo）と 2 案（A/B）時間基準比較", () => {
    let history = createTimebaseHistory(
      makeSnapshot({ fpsKey: "23.976", fpsNum: 24000, fpsDen: 1001, dropFrameTimecode: false }),
    );
    for (let i = 1; i <= 55; i += 1) {
      history = pushTimebaseHistory(
        history,
        makeSnapshot({
          fpsKey: i % 2 === 0 ? "30" : "29.97",
          fpsNum: i % 2 === 0 ? 30 : 30000,
          fpsDen: i % 2 === 0 ? 1 : 1001,
          dropFrameTimecode: i % 2 === 1,
          totalFrames: 1800 + i,
        }),
      );
    }
    expect(history.entries).toHaveLength(MAX_TIMEBASE_HISTORY);
    const undone = undoTimebaseHistory(history);
    expect(undone.snapshot).not.toBeNull();
    expect(redoTimebaseHistory(undone.history).snapshot?.totalFrames).toBe(1855);
    expect(undoTimebaseHistory(createTimebaseHistory(makeSnapshot())).snapshot).toBeNull();

    const diff = computeTimebaseSnapshotDiff(
      makeSnapshot({
        fpsKey: "29.97",
        fpsNum: 30000,
        fpsDen: 1001,
        dropFrameTimecode: true,
        totalFrames: 1798,
        durationTimecode: "00:01:00;00",
        mismatchedClipCount: 1,
      }),
      makeSnapshot({
        fpsKey: "24",
        fpsNum: 24,
        fpsDen: 1,
        dropFrameTimecode: false,
        totalFrames: 1440,
        durationTimecode: "00:01:00:00",
        mismatchedClipCount: 0,
      }),
    );
    expect(diff.count).toBe(5);
  });

  it("シナリオ 4: 3 形式共有（MD/BOM+数式防御CSV/0件ガードJSON・非露出）と重複3方針・不正分数値防御取込", () => {
    const builtIns = cloneBuiltInTimebasePresets();
    const snapshot = makeSnapshot({
      clips: [
        {
          clipLabel: "=HYPERLINK(clip_111) /home/dev/a.mov",
          sourceFpsLabel: "24 fps",
          matchesSequenceFps: false,
        },
      ],
    });

    // 0 件時は JSON 書出ガード
    const emptyJson = exportTimebaseJson(builtIns);
    expect(emptyJson.ok).toBe(false);
    expect(emptyJson.content).toBe("");

    const created = createCustomTimebasePreset({
      name: "=SUM(1,2) 放送基準",
      note: "C:\\work\\seq_999.shitateya",
      snapshot,
      existingPresets: builtIns,
      nowIso: "2026-12-23T13:10:00.000Z",
    });
    const customPreset = created.preset;
    if (!customPreset) throw new Error("expected custom preset");
    const list = [...builtIns, customPreset];

    const md = exportTimebaseMarkdown(snapshot, list);
    expect(md.content).toContain("# タイムライン時間基準・同期検品仕様書");
    expect(md.content).not.toContain("clip_111");
    expect(md.content).not.toContain("seq_999");
    expect(md.content).not.toContain("/home/dev");

    const csv = exportTimebaseCsv(snapshot, list);
    expect(csv.content.charCodeAt(0)).toBe(0xfeff);
    expect(csv.content).toContain("\"'=SUM(1,2)");
    expect(csv.content).not.toContain("clip_111");
    expect(csv.content).not.toContain("seq_999");
    expect(csv.content).not.toContain("/home/dev");

    const json = exportTimebaseJson(list, "2026-12-23T13:10:00.000Z");
    expect(json.ok).toBe(true);
    expect(json.content).not.toContain("seq_999");
    expect(json.content).not.toContain("/home/dev");

    // 破損 JSON / 未知スキーマ
    expect(importTimebaseJson("{bad", list, "skip").ok).toBe(false);
    expect(
      importTimebaseJson(JSON.stringify({ schema: "bad", version: 1, presets: [] }), list, "skip")
        .ok,
    ).toBe(false);

    // ゼロ分母・負値・未対応分数・整数FPSへの不正DF指定を防御
    const dirtyPack = JSON.stringify({
      schema: TIMEBASE_PACK_SCHEMA,
      version: TIMEBASE_PACK_VERSION,
      exportedAt: "2026-12-23T13:20:00.000Z",
      presets: [
        {
          name: customPreset.name,
          note: "更新メモ",
          category: "放送",
          fpsNum: 30000,
          fpsDen: 1001,
          dropFrameTimecode: true,
        },
        {
          name: "劇場アニメ 23.976",
          note: "既定保護",
          category: "アニメ",
          fpsNum: 24,
          fpsDen: 1,
          dropFrameTimecode: true,
        },
        {
          name: "ゼロ分母",
          note: "",
          category: "カスタム",
          fpsNum: 30,
          fpsDen: 0,
          dropFrameTimecode: false,
        },
        {
          name: "負分数",
          note: "",
          category: "カスタム",
          fpsNum: -24,
          fpsDen: 1,
          dropFrameTimecode: false,
        },
        {
          name: "未対応比率",
          note: "",
          category: "カスタム",
          fpsNum: 120,
          fpsDen: 7,
          dropFrameTimecode: false,
        },
      ],
    });

    const skipRes = importTimebaseJson(dirtyPack, list, "skip");
    expect(skipRes.ok).toBe(false); // 全てスキップ/除外
    expect(skipRes.skippedCount).toBe(5);

    const overwriteRes = importTimebaseJson(dirtyPack, list, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1); // 既定は上書きせず別名保存で保護
    expect(overwriteRes.skippedCount).toBe(3); // ゼロ分母・負分数・未対応比率を除外
    expect(overwriteRes.sanitizedCount).toBeGreaterThanOrEqual(4);

    const renameRes = importTimebaseJson(dirtyPack, list, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.addedCount).toBe(2);
    expect(renameRes.skippedCount).toBe(3);
  });
});
