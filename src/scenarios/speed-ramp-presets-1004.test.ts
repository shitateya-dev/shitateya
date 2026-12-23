import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import {
  applySpeedRampPreset,
  createDefaultSpeedRampConfig,
} from "../features/timeline/speedRampCurve";
import {
  CSV_UTF8_BOM,
  captureSpeedRampAbSlot,
  compareSpeedRampConfigs,
  deleteSpeedRampPreset,
  escapeCsvCell,
  exportSpeedRampCsv,
  exportSpeedRampJson,
  exportSpeedRampMarkdown,
  importSpeedRampJson,
  loadSpeedRampPresets,
  persistSpeedRampPresets,
  SPEED_RAMP_PACK_SCHEMA,
  SPEED_RAMP_STORAGE_KEY,
  saveSpeedRampPreset,
  scaleSpeedRampConfigToDuration,
  sortAndFilterSpeedRampPresets,
  toggleSpeedRampPresetFavorite,
} from "../features/timeline/speedRampPresetStore";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    raw: map,
  };
}

describe("Issue #1004: スピードランプ独自見本・2案比較・指示表共有・ライト配色統一", () => {
  it("シナリオ 1: 速度グラフ・適用ボタンがテーマ変数で統一され、固定暗色と裸ホバーが残らず、閉時は重複ポリシーが 0 件", () => {
    const html = renderToStaticMarkup(
      createElement(SpeedRampPanel, {
        clipId: "clip_theme_check",
        sourceDurationMs: 5000,
        playheadOffsetMs: 1200,
        config: applySpeedRampPreset("beat-freeze-hit", 5000),
        onChange: () => {},
        onApply: () => {},
      }),
    );

    expect(html).not.toContain("var(--meter-well-bg)");
    for (const fixedHex of [
      "#15181e",
      "#2a2f3a",
      "#222731",
      "#0f172a",
      "#121418",
      "#ef5350",
      "#475166",
    ]) {
      expect(html).not.toContain(fixedHex);
    }
    expect(html).toContain('fill="var(--bg-canvas)"');
    expect(html).toContain('fill="var(--bg-panel)"');
    expect(html).toContain('fill="var(--tone-cyan-fg)"');
    expect(html).toContain("enabled:hover:brightness-110");
    expect(html).not.toMatch(/(?<!enabled:)hover:brightness-110/);
    expect(html).toContain('data-testid="speed-ramp-library-bar"');
    expect(html).not.toContain("重複時の扱い:");
  });

  it("シナリオ 2: 独自見本の保存・永続化・★先頭固定・検索・削除・比率スケール・既定5種保護・破損復旧", () => {
    const storage = createMemoryStorage();
    storage.setItem(SPEED_RAMP_STORAGE_KEY, "{broken json");
    expect(loadSpeedRampPresets(storage)).toEqual([]);

    const heroCfg = applySpeedRampPreset("hero-slow-drop", 4000);
    const whipCfg = applySpeedRampPreset("whip-accelerate", 4000);

    // 既定5種名は保護され保存・削除できない
    expect(
      saveSpeedRampPreset([], {
        name: "ヒーロー減速",
        sourceDurationMs: 4000,
        config: heroCfg,
      }).ok,
    ).toBe(false);
    expect(deleteSpeedRampPreset([], "hero-slow-drop").ok).toBe(false);

    const first = saveSpeedRampPreset([], {
      name: "錆前スロー",
      memo: "MV決めカット /Users/alice/secret.mp4",
      sourceDurationMs: 4000,
      config: heroCfg,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.saved.memo).not.toContain("/Users/alice");

    const second = saveSpeedRampPreset(first.presets, {
      name: "転換加速",
      memo: "場面切替用",
      sourceDurationMs: 4000,
      config: whipCfg,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const starred = toggleSpeedRampPresetFavorite(second.presets, first.saved.id);
    expect(persistSpeedRampPresets(starred, storage)).toBe(true);

    const reloaded = loadSpeedRampPresets(storage);
    expect(reloaded).toHaveLength(2);
    const sorted = sortAndFilterSpeedRampPresets(reloaded, "", false);
    expect(sorted[0]?.name).toBe("錆前スロー");
    expect(sorted[0]?.favorite).toBe(true);

    const searched = sortAndFilterSpeedRampPresets(reloaded, "場面切替", false);
    expect(searched).toHaveLength(1);
    expect(searched[0]?.name).toBe("転換加速");
    expect(sortAndFilterSpeedRampPresets(reloaded, "", true)).toHaveLength(1);

    // 4秒の見本を8秒クリップへ比率スケール適用
    const scaled = scaleSpeedRampConfigToDuration(reloaded[0].config, 4000, 8000);
    expect(scaled.points[scaled.points.length - 1]?.sourceTimeMs).toBe(8000);

    const removed = deleteSpeedRampPreset(reloaded, reloaded[1].id);
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.presets).toHaveLength(1);
  });

  it("シナリオ 3: 既存操作と独立した 2 案（A / B）比較で差分項目数と出力尺差を正確に算出する", () => {
    const slotA = captureSpeedRampAbSlot("A", applySpeedRampPreset("hero-slow-drop", 5000), 5000);
    const slotB = captureSpeedRampAbSlot("B", applySpeedRampPreset("reverse-rewind", 5000), 5000);
    const cmp = compareSpeedRampConfigs(
      slotA.config,
      slotA.sourceDurationMs,
      slotB.config,
      slotB.sourceDurationMs,
    );
    expect(cmp.diffCount).toBeGreaterThanOrEqual(3);
    expect(cmp.hasPointDiff).toBe(true);
    expect(cmp.hasReverseDiff).toBe(true);
    expect(cmp.hasPitchDiff).toBe(true);
    expect(cmp.durationDeltaMs).not.toBe(0);

    const same = compareSpeedRampConfigs(slotA.config, 5000, slotA.config, 5000);
    expect(same.diffCount).toBe(0);
    expect(same.durationDeltaMs).toBe(0);
  });

  it("シナリオ 4: 3 形式指示表書出（0件ガード・UTF-8 BOM＋数式防御・内部ID/絶対パス非露出）と重複3方針・安全JSON取込", () => {
    // 0件時は JSON 誤書き出しをガード
    expect(exportSpeedRampJson([]).ok).toBe(false);

    const cfg = applySpeedRampPreset("beat-freeze-hit", 5000);
    const saved = saveSpeedRampPreset([], {
      name: "=SUM(A1:A2)",
      memo: "C:\\work\\cut01.mp4 /home/bob/ref.mov file:///tmp/x",
      sourceDurationMs: 5000,
      config: cfg,
      favorite: true,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const md = exportSpeedRampMarkdown(cfg, 5000, saved.presets);
    const csv = exportSpeedRampCsv(cfg, 5000, saved.presets);
    const json = exportSpeedRampJson(saved.presets);
    expect(md.ok && csv.ok && json.ok).toBe(true);
    if (!md.ok || !csv.ok || !json.ok) return;

    expect(csv.content.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(csv.content).toContain("'=SUM(A1:A2)");

    for (const content of [md.content, csv.content, json.content]) {
      expect(content).not.toContain(saved.saved.id);
      expect(content).not.toContain("sp_beat_0");
      expect(content).not.toContain("fz_beat_0");
      expect(content).not.toContain("C:\\work");
      expect(content).not.toContain("/home/bob");
      expect(content).not.toContain("file://");
    }

    // 重複3方針（skip / overwrite / rename）
    const skipRes = importSpeedRampJson(json.content, saved.presets, "skip");
    expect(skipRes.ok && skipRes.skipped === 1 && skipRes.presets.length === 1).toBe(true);

    const overwriteRes = importSpeedRampJson(json.content, saved.presets, "overwrite");
    expect(
      overwriteRes.ok && overwriteRes.overwritten === 1 && overwriteRes.presets.length === 1,
    ).toBe(true);

    const renameRes = importSpeedRampJson(json.content, saved.presets, "rename");
    expect(renameRes.ok && renameRes.renamed === 1 && renameRes.presets.length === 2).toBe(true);

    // 破損JSON・非有限値・範囲外・不正enum防御
    expect(importSpeedRampJson("{invalid", saved.presets, "skip").ok).toBe(false);
    expect(
      importSpeedRampJson(JSON.stringify({ schema: "unknown", presets: [] }), saved.presets, "skip")
        .ok,
    ).toBe(false);

    const dirtyPack = JSON.stringify({
      schema: SPEED_RAMP_PACK_SCHEMA,
      presets: [
        { name: "ヒーロー減速", sourceDurationMs: 5000, config: createDefaultSpeedRampConfig() },
        {
          name: "異常値テスト",
          memo: "ok\u0007 /Users/eve/test.mov",
          sourceDurationMs: 99999999,
          config: {
            points: [
              { sourceTimeMs: -100, speed: 999, ease: "bogus" },
              { sourceTimeMs: Number.NaN, speed: 2, ease: "linear" },
            ],
            freezes: [{ sourceTimeMs: 500, holdDurationMs: 999999 }],
            reverse: true,
            interpolation: "invalid_mode",
          },
        },
      ],
    });
    const dirtyRes = importSpeedRampJson(dirtyPack, [], "skip");
    expect(dirtyRes.ok).toBe(true);
    expect(dirtyRes.rejected).toBe(1);
    expect(dirtyRes.added).toBe(1);
    const imported = dirtyRes.presets[0];
    expect(imported?.memo).not.toContain("/Users/eve");
    expect(imported?.memo).not.toContain("\u0007");
    expect(imported?.config.interpolation).toBe("nearest");
    expect(imported?.config.points[0]?.speed).toBe(16);
    expect(imported?.config.points[0]?.ease).toBe("smooth");
    expect(imported?.config.freezes[0]?.holdDurationMs).toBe(30000);
  });
});
