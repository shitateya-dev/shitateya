import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import {
  clipSpeedRampActions,
  MAX_SPEED_RAMP_HISTORY,
} from "../features/timeline/clipSpeedRampStore";
import { KeyframeGraphEditor } from "../features/timeline/KeyframeGraphEditor";
import {
  CUSTOM_EASING_PRESETS_STORAGE_KEY,
  customEasingPresetActions,
  type KeyframeBezierHandles,
  keyframeCurveStoreActions,
  keyframeSeriesClipboardActions,
  pasteKeyframeSeriesToProperty,
  reverseBezierHandles,
  reverseKeyframeSeries,
  SPLINE_CURVE_PRESETS,
  scaleKeyframeSeriesTime,
  shiftKeyframeSeriesTime,
} from "../features/timeline/keyframeCurveMath";
import { SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import { createDefaultSpeedRampConfig } from "../features/timeline/speedRampCurve";
import type { KeyframeSpecDto, TimelineClipDto_Serialize } from "../generated/bindings";

function ensureMockLocalStorage(): void {
  const backing = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
}

function makeClip(
  id: string,
  durationMs: number,
  keyframes: KeyframeSpecDto[],
): TimelineClipDto_Serialize {
  return {
    id,
    name: `クリップ ${id}`,
    kind: "video",
    assetId: null,
    startMs: 0,
    durationMs,
    sourceOffsetMs: 0,
    gain: 1,
    fadeInMs: 0,
    fadeOutMs: 0,
    opacity: 1,
    blendMode: "normal",
    muted: false,
    locked: false,
    enabled: true,
    subtitle: null,
    transform: {
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
      cropX: 0,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
      flipH: false,
      flipV: false,
    },
    colorGrade: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      highlights: 0,
      shadows: 0,
    },
    effects: [],
    keyframes,
  } as unknown as TimelineClipDto_Serialize;
}

describe("Issue #592: キーフレームグラフ一括操作・カスタム緩急プリセット・スピードランプ Undo/コピー・トークン統一", () => {
  beforeEach(() => {
    ensureMockLocalStorage();
    keyframeCurveStoreActions.reset();
    keyframeSeriesClipboardActions.reset();
    customEasingPresetActions.resetForTesting();
    clipSpeedRampActions.resetAll();
  });

  it("シナリオ 1: キーフレーム列のコピー＆貼付（異単位クランプ・完全独立）・時間反転（不等間隔 2 回対称復帰）・時間伸縮・一括シフト＋負の検証", () => {
    const unevenKeyframes: KeyframeSpecDto[] = [
      { id: "kf_z0", property: "zoom", timeMs: 200, value: 1.0, easing: "ease_in" },
      {
        id: "kf_z1",
        property: "zoom",
        timeMs: 650,
        value: 1.45,
        easing: { cubic_bezier: { x1: 0.22, y1: 1.38, x2: 0.36, y2: 1.0 } },
      },
      { id: "kf_z2", property: "zoom", timeMs: 1800, value: 1.15, easing: "hold" },
      { id: "kf_r0", property: "rotation", timeMs: 0, value: 15, easing: "linear" },
    ];
    const customHandles: Record<string, KeyframeBezierHandles> = {
      kf_z0: [0.42, 0.0, 1.0, 1.0],
      kf_z1: [0.22, 1.38, 0.36, 1.0],
    };

    // 負の検証: 未コピー貼付・0 点コピー/シフト・1 点反転/伸縮・0以下/非有限倍率・非有限シフト
    expect(pasteKeyframeSeriesToProperty(null, unevenKeyframes, "opacity", 1000)).toMatchObject({
      ok: false,
      reason: "empty_clipboard",
    });
    expect(keyframeSeriesClipboardActions.copy(unevenKeyframes, "opacity", "clip_a")).toMatchObject(
      {
        ok: false,
      },
    );
    expect(reverseKeyframeSeries(unevenKeyframes, "rotation", 4000, customHandles)).toMatchObject({
      ok: false,
      reason: "insufficient_points",
    });
    expect(
      scaleKeyframeSeriesTime(unevenKeyframes, "rotation", 2, 4000, customHandles),
    ).toMatchObject({ ok: false, reason: "insufficient_points" });
    expect(scaleKeyframeSeriesTime(unevenKeyframes, "zoom", 0, 4000, customHandles)).toMatchObject({
      ok: false,
      reason: "invalid_scale",
    });
    expect(
      scaleKeyframeSeriesTime(unevenKeyframes, "zoom", Number.NaN, 4000, customHandles),
    ).toMatchObject({ ok: false, reason: "invalid_scale" });
    expect(
      shiftKeyframeSeriesTime(unevenKeyframes, "opacity", 250, 4000, customHandles),
    ).toMatchObject({ ok: false, reason: "empty" });
    expect(
      shiftKeyframeSeriesTime(
        unevenKeyframes,
        "zoom",
        Number.POSITIVE_INFINITY,
        4000,
        customHandles,
      ),
    ).toMatchObject({ ok: false, reason: "invalid_shift" });

    // コピー＆異単位プロパティ（zoom -> opacity）＋短尺クリップ（1000ms）への貼付
    const copyRes = keyframeSeriesClipboardActions.copy(
      unevenKeyframes,
      "zoom",
      "clip_a",
      customHandles,
    );
    expect(copyRes.ok).toBe(true);
    const clipboard = keyframeSeriesClipboardActions.get();
    expect(clipboard?.items).toHaveLength(3);

    const pasteRes = pasteKeyframeSeriesToProperty(
      clipboard,
      [{ id: "kf_op_old", property: "opacity", timeMs: 0, value: 0.5, easing: "linear" }],
      "opacity",
      1000,
    );
    expect(pasteRes.ok).toBe(true);
    if (pasteRes.ok) {
      expect(pasteRes.removedIds).toEqual(["kf_op_old"]);
      expect(pasteRes.keyframes.map((k) => k.id)).not.toContain("kf_z0");
      expect(pasteRes.keyframes.every((k) => k.property === "opacity")).toBe(true);
      expect(pasteRes.keyframes[2].timeMs).toBe(1000); // 1800ms clamped to clip duration 1000ms
      expect(pasteRes.keyframes[1].value).toBeLessThanOrEqual(1); // 1.45 clamped to opacity max 1.0
      // 元配列から完全分離（ディープコピー確認）
      pasteRes.keyframes[0].value = 0.1;
      expect(clipboard?.items[0].value).toBe(1.0);
      expect(unevenKeyframes[0].value).toBe(1.0);
    }

    // 不等間隔 3 点の時間反転（区間緩急の逆順割当＋ベジェ対称反転＋2 回適用で完全一致）
    const rev1 = reverseKeyframeSeries(unevenKeyframes, "zoom", 4000, customHandles);
    expect(rev1.ok).toBe(true);
    if (!rev1.ok) return;
    // 元間隔: [200, 650, 1800] (450ms, 1150ms) -> 反転後: [200, 1350, 1800] (1150ms, 450ms)
    expect(rev1.keyframes.map((k) => k.timeMs)).toEqual([200, 1350, 1800]);
    expect(rev1.keyframes.map((k) => k.value)).toEqual([1.15, 1.45, 1.0]);
    expect(rev1.handlesById.kf_z0).toEqual(reverseBezierHandles(customHandles.kf_z1));
    expect(rev1.handlesById.kf_z1).toEqual(reverseBezierHandles(customHandles.kf_z0));

    // 2 回目の反転で元の時刻・値・ベジェ制御点へ完全復帰
    const nextHandles = Object.fromEntries(
      Object.entries(rev1.handlesById).filter(
        (entry): entry is [string, KeyframeBezierHandles] => entry[1] !== null,
      ),
    );
    const rev2 = reverseKeyframeSeries(rev1.keyframes, "zoom", 4000, nextHandles);
    expect(rev2.ok).toBe(true);
    if (!rev2.ok) return;
    expect(rev2.keyframes.map((k) => k.timeMs)).toEqual([200, 650, 1800]);
    expect(rev2.keyframes.map((k) => k.value)).toEqual([1.0, 1.45, 1.15]);
    expect(rev2.handlesById.kf_z0).toEqual(customHandles.kf_z0);
    expect(rev2.handlesById.kf_z1).toEqual(customHandles.kf_z1);

    // 時間伸縮（0.5x / 2.0x）と一括シフト（クランプ含む）
    const half = scaleKeyframeSeriesTime(unevenKeyframes, "zoom", 0.5, 4000, customHandles);
    expect(half.ok).toBe(true);
    if (half.ok) {
      expect(half.keyframes.map((k) => k.timeMs)).toEqual([200, 425, 1000]);
    }
    const doubleClamped = scaleKeyframeSeriesTime(
      unevenKeyframes,
      "zoom",
      2.0,
      2000,
      customHandles,
    );
    expect(doubleClamped.ok).toBe(true);
    if (doubleClamped.ok) {
      expect(doubleClamped.keyframes.map((k) => k.timeMs)).toEqual([200, 1100, 2000]);
    }
    const shifted = shiftKeyframeSeriesTime(unevenKeyframes, "zoom", -500, 4000, customHandles);
    expect(shifted.ok).toBe(true);
    if (shifted.ok) {
      expect(shifted.keyframes.map((k) => k.timeMs)).toEqual([0, 150, 1300]);
    }
  });

  it("シナリオ 2: カスタムベジェ緩急プリセット保存・永続化・破損 JSON 復旧・空名/重複名/標準保護の負の検証", () => {
    const customHandles: KeyframeBezierHandles = [0.22, 1.38, 0.36, 1.0];

    // 負の検証: 空名 / 空白のみ / 標準プリセット重複 / 存在しない削除 / 標準削除
    expect(customEasingPresetActions.savePreset("   ", customHandles)).toMatchObject({
      ok: false,
      reason: "empty_name",
    });
    expect(
      customEasingPresetActions.savePreset(SPLINE_CURVE_PRESETS[0].label, customHandles),
    ).toMatchObject({ ok: false, reason: "duplicate_name" });
    expect(customEasingPresetActions.deletePreset("missing_id")).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(customEasingPresetActions.deletePreset(SPLINE_CURVE_PRESETS[0].id)).toMatchObject({
      ok: false,
      reason: "builtin_protected",
    });

    // 保存成功＆前後空白トリム・大文字小文字重複拒否
    const saved = customEasingPresetActions.savePreset("  Bounce Pop  ", customHandles);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.preset.name).toBe("Bounce Pop");
    expect(customEasingPresetActions.savePreset("bounce pop", [0.1, 0.2, 0.8, 0.9])).toMatchObject({
      ok: false,
      reason: "duplicate_name",
    });

    // 永続化・再読込復元
    customEasingPresetActions.reloadFromStorageForTesting();
    const reloaded = customEasingPresetActions.getPresets();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].name).toBe("Bounce Pop");
    expect(reloaded[0].handles).toEqual(customHandles);

    // 削除
    expect(customEasingPresetActions.deletePreset(saved.preset.id).ok).toBe(true);
    expect(customEasingPresetActions.getPresets()).toHaveLength(0);

    // 破損 JSON 安全復旧
    localStorage.setItem(CUSTOM_EASING_PRESETS_STORAGE_KEY, "{broken-json");
    customEasingPresetActions.reloadFromStorageForTesting();
    expect(customEasingPresetActions.getPresets()).toEqual([]);
  });

  it("シナリオ 3: スピードランプ専用 Undo/Redo（独立・上限 50・Redo クリア）＆クリップ間コピー/貼付（尺比率スケール・同一対象抑止）", () => {
    // 負の検証: 空履歴 no-op・未コピー貼付拒否
    expect(clipSpeedRampActions.undo("clip_a")).toBe(false);
    expect(clipSpeedRampActions.redo("clip_a")).toBe(false);
    expect(clipSpeedRampActions.pasteClipConfig("clip_b", 2000)).toMatchObject({
      ok: false,
      reason: "empty_clipboard",
    });

    // クリップ A で複数編集
    clipSpeedRampActions.applyPreset("clip_a", "beat-freeze-hit", 4000);
    clipSpeedRampActions.toggleReverse("clip_a", 4000);
    clipSpeedRampActions.setInterpolation("clip_a", "frame_blend", 4000);

    // クリップ B には A の履歴が混入しない
    expect(clipSpeedRampActions.getHistoryStatus("clip_b")).toEqual({
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
    });
    expect(clipSpeedRampActions.getHistoryStatus("clip_a").undoCount).toBe(3);

    // Undo / Redo 復元
    expect(clipSpeedRampActions.undo("clip_a")).toBe(true);
    expect(clipSpeedRampActions.getClipState("clip_a").config.interpolation).toBe("optical_flow");
    expect(clipSpeedRampActions.undo("clip_a")).toBe(true);
    expect(clipSpeedRampActions.getClipState("clip_a").config.reverse).toBe(false);
    expect(clipSpeedRampActions.redo("clip_a")).toBe(true);
    expect(clipSpeedRampActions.getClipState("clip_a").config.reverse).toBe(true);

    // 新規編集で Redo クリア
    clipSpeedRampActions.togglePreservePitch("clip_a", 4000);
    expect(clipSpeedRampActions.getHistoryStatus("clip_a").canRedo).toBe(false);

    // コピー & 同一クリップ貼付抑止 & 別クリップ（半尺 2000ms）貼付・ディープコピー独立性
    clipSpeedRampActions.copyClipConfig("clip_a", 4000);
    expect(clipSpeedRampActions.pasteClipConfig("clip_a", 4000)).toMatchObject({
      ok: false,
      reason: "same_target",
    });
    const pasteRes = clipSpeedRampActions.pasteClipConfig("clip_b", 2000);
    expect(pasteRes.ok).toBe(true);
    if (pasteRes.ok) {
      expect(pasteRes.config.points[pasteRes.config.points.length - 1].sourceTimeMs).toBe(2000);
      expect(pasteRes.config.freezes[0].sourceTimeMs).toBe(900); // 1800ms * (2000 / 4000)
      expect(pasteRes.config.reverse).toBe(true);
      expect(pasteRes.config.preservePitch).toBe(false);
    }

    // 貼付後に B を編集しても A とクリップボードは非破壊
    clipSpeedRampActions.toggleReverse("clip_b", 2000);
    expect(clipSpeedRampActions.getClipState("clip_a").config.reverse).toBe(true);
    expect(clipSpeedRampActions.getClipboard()?.config.reverse).toBe(true);

    // 貼付も Undo 可能
    expect(clipSpeedRampActions.undo("clip_b")).toBe(true);
    expect(clipSpeedRampActions.getClipState("clip_b").config.reverse).toBe(true);

    // 履歴上限 50 件ガード
    for (let i = 0; i < MAX_SPEED_RAMP_HISTORY + 10; i += 1) {
      clipSpeedRampActions.toggleReverse("clip_c", 1000);
    }
    expect(clipSpeedRampActions.getHistoryStatus("clip_c").undoCount).toBe(MAX_SPEED_RAMP_HISTORY);
  });

  it("シナリオ 4: SpeedRampPanel 固定色 10 箇所・KeyframeGraphEditor・KeyframeInspectorTab のトークン統一と新 UI 要素描画", () => {
    const srcFiles = [
      "src/features/timeline/SpeedRampPanel.tsx",
      "src/features/timeline/KeyframeGraphEditor.tsx",
      "src/features/timeline/KeyframeInspectorTab.tsx",
    ];
    for (const rel of srcFiles) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8");
      const hardcodedMatches = source.match(/(?:bg|text|border)-\[#[0-9a-fA-F]{3,8}\]/g) ?? [];
      expect(hardcodedMatches, `${rel} に固定色 Tailwind クラスが残っています`).toEqual([]);
    }

    const clip = makeClip("clip_ui", 3000, [
      { id: "k1", property: "zoom", timeMs: 0, value: 1.0, easing: "linear" },
      { id: "k2", property: "zoom", timeMs: 1200, value: 1.3, easing: "ease_out" },
    ]);
    const graphHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip,
        property: "zoom",
        playheadLocalMs: 600,
        fallbackValue: 1,
        selectedKeyframeId: "k1",
        customHandlesById: {},
        hasClipboard: false,
        customPresets: [
          {
            id: "cp_1",
            name: "弾む登場",
            handles: [0.22, 1.38, 0.36, 1.0],
            createdAt: 1,
          },
        ],
        onSelectProperty: () => undefined,
        onSelectKeyframe: () => undefined,
        onSeekLocalMs: () => undefined,
        onUpdateKeyframe: () => undefined,
        onUpdateSegmentHandles: () => undefined,
        onApplySplinePreset: () => undefined,
        onQuickAddAtPlayhead: () => undefined,
        onCopySeries: () => undefined,
        onPasteSeries: () => undefined,
        onReverseSeries: () => undefined,
        onScaleSeriesTime: () => undefined,
        onShiftSeriesTime: () => undefined,
        onSaveCustomPreset: () => ({
          ok: true as const,
          preset: { id: "cp_2", name: "保存", handles: [0, 0, 1, 1] as const, createdAt: 2 },
          message: "保存",
        }),
        onApplyCustomPreset: () => undefined,
        onDeleteCustomPreset: () => undefined,
      }),
    );
    expect(graphHtml).toContain('data-testid="keyframe-series-ops-bar"');
    expect(graphHtml).toContain('data-testid="keyframe-copy-series-btn"');
    expect(graphHtml).toContain('data-testid="keyframe-paste-series-btn"');
    expect(graphHtml).toContain('data-testid="keyframe-reverse-series-btn"');
    expect(graphHtml).toContain('data-keyframe-scale="0.5"');
    expect(graphHtml).toContain('data-keyframe-scale="2"');
    expect(graphHtml).toContain('data-testid="keyframe-shift-apply-btn"');
    expect(graphHtml).toContain('data-testid="keyframe-custom-presets"');
    expect(graphHtml).toContain("弾む登場");
    expect(graphHtml).toContain("var(--meter-well-bg)");

    const rampHtml = renderToStaticMarkup(
      createElement(SpeedRampPanel, {
        clipId: "clip_ui",
        sourceDurationMs: 3000,
        playheadOffsetMs: 500,
        config: {
          ...createDefaultSpeedRampConfig(),
          reverse: true,
          freezes: [{ id: "fz_1", sourceTimeMs: 1000, holdDurationMs: 500 }],
        },
        canUndo: true,
        canRedo: false,
        hasClipboard: true,
        isSameClipboardSource: true,
        onChange: () => undefined,
        onUndo: () => undefined,
        onRedo: () => undefined,
        onCopyConfig: () => undefined,
        onPasteConfig: () => undefined,
      }),
    );
    expect(rampHtml).toContain('data-testid="speed-ramp-ops-bar"');
    expect(rampHtml).toContain('data-testid="speed-ramp-undo-btn"');
    expect(rampHtml).toContain('data-testid="speed-ramp-redo-btn"');
    expect(rampHtml).toContain('data-testid="speed-ramp-copy-btn"');
    expect(rampHtml).toContain('data-testid="speed-ramp-paste-btn"');
    expect(rampHtml).toContain("var(--tone-purple-border)");
    expect(rampHtml).toContain("var(--tone-cyan-fg)");
    expect(rampHtml).toContain("var(--meter-well-bg)");
  });
});
