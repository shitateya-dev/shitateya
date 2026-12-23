import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MONITOR_SAFE_ZONE_STORAGE_KEY,
  monitorSafeZoneActions,
} from "../features/timeline/monitorSafeZoneStore";
import { SafeZoneToolbar } from "../features/timeline/SafeZoneOverlay";
import {
  clampAspectMaskOpacity,
  computeAspectMaskRects,
  computeSnsSafeZone,
  SAFE_ZONE_GUIDE_OPTIONS,
  SNS_SAFE_ZONE_PRESET_IDS,
} from "../features/timeline/safeZoneGuides";
import {
  clearCustomDeliverPresets,
  DELIVER_SOCIAL_PRESETS,
  exportCustomDeliverPresetsJson,
  importCustomDeliverPresetsJson,
  loadCustomDeliverPresets,
  removeCustomDeliverPreset,
  saveCustomDeliverPresets,
  validateAndCreateCustomDeliverPreset,
} from "../features/topbar/deliverPresetsEngine";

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

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  monitorSafeZoneActions.reset({ clearStorage: true });
  clearCustomDeliverPresets();
});

afterEach(() => {
  monitorSafeZoneActions.reset({ clearStorage: true });
  clearCustomDeliverPresets();
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("Issue #663: 安全枠拡張（IG 4:5 / X 16:9 / アスペクト比マスク / 固定色解消）＆カスタム納品プリセット", () => {
  it("シナリオ1: Instagram 4:5 と X 16:9 の安全枠が既存4媒体を壊さず利用でき、再読込復元・破損復旧する", () => {
    expect(SNS_SAFE_ZONE_PRESET_IDS).toContain("instagram_4_5");
    expect(SNS_SAFE_ZONE_PRESET_IDS).toContain("x_twitter_16_9");
    expect(SAFE_ZONE_GUIDE_OPTIONS.filter((o) => o.category === "sns")).toHaveLength(6);

    const ig = computeSnsSafeZone("instagram_4_5", 1080, 1350);
    expect(ig.dangerZones.length).toBeGreaterThanOrEqual(3);
    const x169 = computeSnsSafeZone("x_twitter_16_9", 1920, 1080);
    expect(x169.dangerZones.length).toBeGreaterThanOrEqual(3);

    monitorSafeZoneActions.setActiveGuides(["instagram_4_5"]);
    monitorSafeZoneActions.setAspectMask("scope_2_39");
    monitorSafeZoneActions.setAspectMaskOpacity(0.8);
    monitorSafeZoneActions.reset({ clearStorage: false });
    const restored = monitorSafeZoneActions.hydrateFromStorage();
    expect(restored.activeGuides).toEqual(["instagram_4_5"]);
    expect(restored.aspectMask).toBe("scope_2_39");
    expect(restored.aspectMaskOpacity).toBe(0.8);

    // 破損データ安全復旧
    globalThis.localStorage.setItem(MONITOR_SAFE_ZONE_STORAGE_KEY, "{broken");
    const recovered = monitorSafeZoneActions.hydrateFromStorage();
    expect(recovered.aspectMask).toBe("none");
    expect(recovered.activeGuides).toEqual([]);
  });

  it("シナリオ2: アスペクト比マスクのレターボックス/ピラーボックス計算と不透明度クランプ", () => {
    // なし -> 遮蔽0
    expect(computeAspectMaskRects("none", 1920, 1080).bars).toHaveLength(0);

    // 16:9 に 2.39:1 -> 上下レターボックス2本
    const scope = computeAspectMaskRects("scope_2_39", 1920, 1080);
    expect(scope.bars).toHaveLength(2);
    expect(scope.bars[0].y).toBe(0);
    expect(scope.bars[0].width).toBe(1920);
    expect(scope.bars[0].height).toBeCloseTo((1080 - 1920 / 2.39) / 2, 1);

    // 16:9 に 1:1 -> 左右ピラーボックス2本
    const sq = computeAspectMaskRects("square_1_1", 1920, 1080);
    expect(sq.bars).toHaveLength(2);
    expect(sq.bars[0].x).toBe(0);
    expect(sq.bars[0].width).toBeCloseTo(420, 1);
    expect(sq.bars[0].height).toBe(1080);

    // 比率一致 (1:1 フレームに 1:1 マスク) -> 遮蔽0
    expect(computeAspectMaskRects("square_1_1", 1080, 1080).bars).toHaveLength(0);

    // 不透明度クランプ
    expect(clampAspectMaskOpacity(-1)).toBe(0.2);
    expect(clampAspectMaskOpacity(2)).toBe(1.0);
    expect(clampAspectMaskOpacity(Number.NaN)).toBe(0.72);
  });

  it("シナリオ3〜4: カスタム納品プリセット検証・標準保護・JSON往復共有・同名スキップ・破損JSON保護", () => {
    // 不正値拒否
    expect(
      validateAndCreateCustomDeliverPreset(
        {
          label: "   ",
          width: 1920,
          height: 1080,
          fps: 30,
          format: "mp4_h264",
          qualityPreset: "high",
          videoBitrateKbps: 12000,
          includeSubtitles: true,
          loudnessTarget: "lufs_14",
        },
        [],
      ).ok,
    ).toBe(false);
    expect(
      validateAndCreateCustomDeliverPreset(
        {
          label: "不正解像度",
          width: 10,
          height: 1080,
          fps: 30,
          format: "mp4_h264",
          qualityPreset: "high",
          videoBitrateKbps: 12000,
          includeSubtitles: true,
          loudnessTarget: "lufs_14",
        },
        [],
      ).ok,
    ).toBe(false);
    expect(
      validateAndCreateCustomDeliverPreset(
        {
          label: "不正FPS",
          width: 1920,
          height: 1080,
          fps: 0,
          format: "mp4_h264",
          qualityPreset: "high",
          videoBitrateKbps: 12000,
          includeSubtitles: true,
          loudnessTarget: "lufs_14",
        },
        [],
      ).ok,
    ).toBe(false);

    // 正常保存・永続化・重複拒否
    const created = validateAndCreateCustomDeliverPreset(
      {
        label: "自社広告 4K60",
        width: 3840,
        height: 2160,
        fps: 60,
        format: "mp4_h264",
        qualityPreset: "high",
        videoBitrateKbps: 25000,
        includeSubtitles: true,
        loudnessTarget: "lufs_14",
      },
      [],
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    saveCustomDeliverPresets(created.nextPresets);
    const reloaded = loadCustomDeliverPresets();
    expect(reloaded).toHaveLength(1);
    expect(
      validateAndCreateCustomDeliverPreset(
        {
          label: DELIVER_SOCIAL_PRESETS[0].label,
          width: 1920,
          height: 1080,
          fps: 30,
          format: "mp4_h264",
          qualityPreset: "high",
          videoBitrateKbps: 12000,
          includeSubtitles: true,
          loudnessTarget: "lufs_14",
        },
        reloaded,
      ).ok,
    ).toBe(false);

    // 標準プリセットは削除不可
    expect(removeCustomDeliverPreset(reloaded, DELIVER_SOCIAL_PRESETS[0].id)).toHaveLength(1);

    // JSON 往復＆重複スキップ
    const json = exportCustomDeliverPresetsJson(reloaded);
    const dupImport = importCustomDeliverPresetsJson(json, reloaded);
    expect(dupImport.ok).toBe(true);
    if (dupImport.ok) {
      expect(dupImport.addedCount).toBe(0);
      expect(dupImport.skippedCount).toBe(1);
      expect(dupImport.nextPresets).toHaveLength(1);
    }

    const freshImport = importCustomDeliverPresetsJson(json, []);
    expect(freshImport.ok).toBe(true);
    if (freshImport.ok) {
      expect(freshImport.addedCount).toBe(1);
      expect(freshImport.nextPresets[0]).toMatchObject({
        label: "自社広告 4K60",
        width: 3840,
        height: 2160,
        fps: 60,
        includeSubtitles: true,
      });
    }

    // 破損 JSON 拒否（既存データ保護）
    expect(importCustomDeliverPresetsJson("{broken", reloaded).ok).toBe(false);
    expect(importCustomDeliverPresetsJson('{"nope":1}', reloaded).ok).toBe(false);
  });

  it("シナリオ5: SafeZoneToolbar に固定暗色 #ffd3d3 / #f5d58c が残っていないこと", () => {
    const html = renderToStaticMarkup(
      createElement(SafeZoneToolbar, {
        activeGuides: ["broadcast_safe", "instagram_4_5"],
        opacity: 0.78,
        onToggleGuide: () => {},
        onOpacityChange: () => {},
      }),
    );
    expect(html).not.toContain("#ffd3d3");
    expect(html).not.toContain("#f5d58c");
    expect(html).toContain('data-testid="safe-zone-aspect-mask-select"');
    expect(html).toContain('data-testid="safe-zone-toggle-instagram_4_5"');
    expect(html).toContain('data-testid="safe-zone-toggle-x_twitter_16_9"');
  });
});
