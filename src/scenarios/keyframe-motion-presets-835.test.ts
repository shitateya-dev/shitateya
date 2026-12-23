import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { KeyframeInspectorTab } from "../features/timeline/KeyframeInspectorTab";
import type { KeyframeBezierHandles } from "../features/timeline/keyframeCurveMath";
import {
  captureMotionItems,
  cloneKeyframeSnapshot,
  computeKeyframesSignature,
  KEYFRAME_MOTION_PACK_SCHEMA,
  KEYFRAME_MOTION_PRESETS_STORAGE_KEY,
  keyframeMotionPresetActions,
  listFilteredMotionPresets,
  MAX_MOTION_UNDO_HISTORY,
  materializeMotionItems,
} from "../features/timeline/keyframeMotionPresetStore";
import type { KeyframeSpecDto, TimelineClipDto_Serialize } from "../generated/bindings";

function makeClip(
  id: string,
  durationMs: number,
  keyframes: KeyframeSpecDto[],
): TimelineClipDto_Serialize {
  return {
    id,
    name: `クリップ-${id}`,
    sourceAssetId: null,
    sourcePath: null,
    startMs: 0,
    durationMs,
    sourceInMs: 0,
    speed: 1,
    volume: 1,
    muted: false,
    opacity: 1,
    blendMode: "normal",
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    effects: [],
    keyframes,
    labelColor: "blue",
  } as unknown as TimelineClipDto_Serialize;
}

function makeMockStudio(playheadMs = 0): StudioStateController {
  const noop = () => undefined;
  const asyncNoop = async () => undefined;
  return {
    playheadMs,
    selectedTrackId: "track_v1",
    setPlayheadMs: noop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    updateClipKeyframe: asyncNoop,
  } as unknown as StudioStateController;
}

describe("キーフレーム編集の全項目自作モーション・一括コピー貼付・専用Undo/Redo・共有 (Issue #835)", () => {
  beforeEach(() => {
    keyframeMotionPresetActions.resetForTesting();
  });

  afterEach(() => {
    keyframeMotionPresetActions.resetForTesting();
  });

  it("シナリオ 1: 全項目自作モーションの保存・お気に入り先頭固定・検索・比率追従適用・衝突統合・ゼロ尺防御・破損復旧", () => {
    const sampleKeyframes: KeyframeSpecDto[] = [
      { id: "kf_z0", property: "zoom", timeMs: 0, value: 1.0, easing: "ease_out" },
      { id: "kf_z1", property: "zoom", timeMs: 2000, value: 1.4, easing: "hold" },
      { id: "kf_o0", property: "opacity", timeMs: 500, value: 0.2, easing: "ease_in_out" },
    ];
    const customHandles: Record<string, KeyframeBezierHandles> = {
      kf_z0: [0.34, 1.56, 0.64, 1.0],
    };

    // 入力ガード
    expect(keyframeMotionPresetActions.savePreset("   ", "", sampleKeyframes, 2000).ok).toBe(false);
    expect(keyframeMotionPresetActions.savePreset("空モーション", "", [], 2000).ok).toBe(false);

    // 複数項目をメモ付きで保存
    const saved1 = keyframeMotionPresetActions.savePreset(
      "登場ズームフェード",
      "冒頭タイトル用",
      sampleKeyframes,
      2000,
      customHandles,
    );
    expect(saved1.ok).toBe(true);
    if (!saved1.ok) return;

    // 重複名拒否（大文字小文字・前後空白無視）
    expect(
      keyframeMotionPresetActions.savePreset(" 登場ズームフェード ", "", sampleKeyframes, 2000).ok,
    ).toBe(false);

    const saved2 = keyframeMotionPresetActions.savePreset(
      "停止フリップ",
      "場面切替強調",
      [
        { id: "kf_r0", property: "rotation", timeMs: 0, value: 0, easing: "hold" },
        { id: "kf_r1", property: "rotation", timeMs: 1000, value: 90, easing: "hold" },
      ],
      1000,
    );
    expect(saved2.ok).toBe(true);
    if (!saved2.ok) return;

    // お気に入り固定で先頭表示・検索絞り込み
    expect(keyframeMotionPresetActions.toggleFavorite(saved1.preset.id)).toBe(true);
    const allSorted = listFilteredMotionPresets(keyframeMotionPresetActions.getState(), "", false);
    expect(allSorted[0].name).toBe("登場ズームフェード");
    expect(
      listFilteredMotionPresets(keyframeMotionPresetActions.getState(), "", true),
    ).toHaveLength(1);
    expect(
      listFilteredMotionPresets(keyframeMotionPresetActions.getState(), "不透明度", false),
    ).toHaveLength(1);
    expect(
      listFilteredMotionPresets(keyframeMotionPresetActions.getState(), "切替強調", false)[0].name,
    ).toBe("停止フリップ");

    // 尺 4000ms の別クリップへ比率追従適用（0 / 0.25 / 1.0 → 0 / 1000 / 4000ms）
    const scaled = materializeMotionItems(saved1.preset.items, 4000);
    expect(scaled.mergedCount).toBe(0);
    expect(scaled.keyframes.map((k) => [k.property, k.timeMs, k.value])).toEqual([
      ["zoom", 0, 1.0],
      ["opacity", 1000, 0.2],
      ["zoom", 4000, 1.4],
    ]);
    const zoom0 = scaled.keyframes[0];
    expect(scaled.handlesById[zoom0.id]).toEqual([0.34, 1.56, 0.64, 1.0]);
    const zoom1 = scaled.keyframes[2];
    expect(scaled.handlesById[zoom1.id]).toBeNull();

    // ゼロ尺・負尺ガード（ゼロ除算 / NaN なし）
    const zeroCaptured = captureMotionItems(sampleKeyframes, 0);
    expect(
      zeroCaptured.every((item) => Number.isFinite(item.timeRatio) && item.timeRatio === 0),
    ).toBe(true);
    const negMaterialized = materializeMotionItems(saved1.preset.items, -500);
    expect(
      negMaterialized.keyframes.every((k) => Number.isFinite(k.timeMs) && k.timeMs === 0),
    ).toBe(true);

    // 短い尺へ縮小した際の同一プロパティ時刻衝突を安全に統合
    const shortScaled = materializeMotionItems(
      [
        { property: "zoom", timeRatio: 0.0, value: 1.0, easing: "linear" },
        { property: "zoom", timeRatio: 0.0001, value: 1.8, easing: "ease_out" },
      ],
      10,
    );
    expect(shortScaled.mergedCount).toBe(1);
    expect(shortScaled.keyframes).toHaveLength(1);
    expect(shortScaled.keyframes[0].timeMs).toBe(0);
    expect(shortScaled.keyframes[0].value).toBe(1.8);

    // 削除時にお気に入り ID も同時除去
    expect(keyframeMotionPresetActions.deletePreset(saved1.preset.id).ok).toBe(true);
    expect(keyframeMotionPresetActions.getState().favoriteIds).toEqual([]);

    // 破損 localStorage 復旧 & 孤立お気に入り ID 除去
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(KEYFRAME_MOTION_PRESETS_STORAGE_KEY, "{broken-json");
      keyframeMotionPresetActions.reloadFromStorageForTesting();
      expect(keyframeMotionPresetActions.getState().presets).toEqual([]);

      localStorage.setItem(
        KEYFRAME_MOTION_PRESETS_STORAGE_KEY,
        JSON.stringify({
          presets: [
            {
              id: "kmp-ok",
              name: "復旧済み",
              note: "",
              createdAt: 100,
              items: [{ property: "zoom", timeRatio: 0.5, value: 1.2, easing: "linear" }],
            },
          ],
          favoriteIds: ["kmp-orphan", "kmp-ok"],
        }),
      );
      keyframeMotionPresetActions.reloadFromStorageForTesting();
      expect(keyframeMotionPresetActions.getState().favoriteIds).toEqual(["kmp-ok"]);
    }
  });

  it("シナリオ 2: 全項目ディープコピー貼付と専用 Undo/Redo スナップショット分離", () => {
    const sourceKeyframes: KeyframeSpecDto[] = [
      {
        id: "kf_src_1",
        property: "zoom",
        timeMs: 0,
        value: 1.0,
        easing: { cubic_bezier: { x1: 0.2, y1: 1.2, x2: 0.4, y2: 1.0 } },
      },
      { id: "kf_src_2", property: "opacity", timeMs: 1000, value: 0.5, easing: "ease_out" },
    ];
    const copied = keyframeMotionPresetActions.copyToClipboard(sourceKeyframes, 2000);
    expect(copied.ok).toBe(true);

    // 元配列・ハンドルオブジェクトを変更してもクリップボードに影響しない（ディープコピー）
    sourceKeyframes[0].value = 4.9;
    if (
      typeof sourceKeyframes[0].easing === "object" &&
      "cubic_bezier" in sourceKeyframes[0].easing
    ) {
      sourceKeyframes[0].easing.cubic_bezier.x1 = 0.99;
    }
    const clip = keyframeMotionPresetActions.getClipboard();
    expect(clip).not.toBeNull();
    expect(clip?.items[0].value).toBe(1.0);
    expect(clip?.propertyCount).toBe(2);

    // スナップショット独立性と上限・シグネチャ変化検知
    const snap = cloneKeyframeSnapshot(sourceKeyframes, { kf_src_1: [0.2, 1.2, 0.4, 1.0] });
    const sigBefore = computeKeyframesSignature(snap.keyframes);
    snap.keyframes[0].timeMs = 300;
    expect(computeKeyframesSignature(snap.keyframes)).not.toBe(sigBefore);
    expect(MAX_MOTION_UNDO_HISTORY).toBe(50);
  });

  it("シナリオ 3: JSON 共有書き出し（内部 ID 非露出）と重複 3 方針・範囲補正・破損防御取り込み", () => {
    // 0 件書き出しガード
    expect(keyframeMotionPresetActions.exportJson().ok).toBe(false);

    const saved = keyframeMotionPresetActions.savePreset(
      "登場ズーム",
      "共有元",
      [
        { id: "kf_a", property: "zoom", timeMs: 0, value: 1.0, easing: "ease_out" },
        { id: "kf_b", property: "opacity", timeMs: 1000, value: 0.8, easing: "hold" },
      ],
      1000,
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    keyframeMotionPresetActions.toggleFavorite(saved.preset.id);

    const exported = keyframeMotionPresetActions.exportJson();
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("kmp-");
    expect(exported.json).not.toContain("kf_");

    // 破損 JSON・不正スキーマ防御
    expect(keyframeMotionPresetActions.importJson("{not json", "skip").ok).toBe(false);
    expect(
      keyframeMotionPresetActions.importJson(
        JSON.stringify({ schema: "other.schema", presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);

    // 1) skip: 既存と重複する項目はスキップし、補正カウントを汚さない
    const incomingPayload = JSON.stringify({
      schema: KEYFRAME_MOTION_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          name: "登場ズーム",
          note: "上書き予定",
          favorite: false,
          items: [
            {
              property: "zoom",
              timeRatio: 1.5,
              value: 99,
              easing: "ease_in",
              handles: [2, 9, -1, 0.5],
            },
          ],
        },
        {
          name: "不正項目のみ",
          note: "",
          items: [{ property: "unknown_prop", timeRatio: 0.5, value: 1, easing: "linear" }],
        },
        {
          name: "制御\u0000文字\nテスト",
          note: "正常\u0007メモ",
          items: [{ property: "blur_radius", timeRatio: -0.2, value: 120, easing: "bad_easing" }],
        },
      ],
    });
    const skipRes = keyframeMotionPresetActions.importJson(incomingPayload, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skipped).toBe(1);
    expect(skipRes.added).toBe(1);
    expect(skipRes.invalid).toBe(1);
    expect(skipRes.clamped).toBe(3); // timeRatio, value, easing のみ
    expect(skipRes.message).toContain("取り込み完了:");

    // 2) overwrite: 既存 ID・お気に入り状態を維持したまま範囲補正して上書き
    const overwriteRes = keyframeMotionPresetActions.importJson(
      JSON.stringify({
        schema: KEYFRAME_MOTION_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "登場ズーム",
            note: "更新後",
            favorite: false,
            items: [
              {
                property: "zoom",
                timeRatio: 1.5,
                value: 99,
                easing: "ease_out",
                handles: [1.5, 4.0, -0.5, -3.0],
              },
            ],
          },
        ],
      }),
      "overwrite",
    );
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.clamped).toBe(3);
    const afterOverwrite = keyframeMotionPresetActions.getState();
    const kept = afterOverwrite.presets.find((p) => p.name === "登場ズーム");
    expect(kept?.id).toBe(saved.preset.id);
    expect(afterOverwrite.favoriteIds).toContain(saved.preset.id);
    expect(kept?.items[0].timeRatio).toBe(1);
    expect(kept?.items[0].value).toBe(5);
    expect(kept?.items[0].handles).toEqual([1, 3.5, 0, -2.5]);

    // 3) rename: 重複時に別名追加
    const renameRes = keyframeMotionPresetActions.importJson(
      JSON.stringify({
        schema: KEYFRAME_MOTION_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "登場ズーム",
            note: "別名版",
            items: [{ property: "opacity", timeRatio: 0.5, value: 0.4, easing: "linear" }],
          },
        ],
      }),
      "rename",
    );
    expect(renameRes.added).toBe(1);
    expect(
      keyframeMotionPresetActions.getState().presets.some((p) => p.name === "登場ズーム (2)"),
    ).toBe(true);
  });

  it("シナリオ 4: 極小文字 6 箇所撤去・禁則スタイルゼロ・新 UI 描画（内部 ID 非露出・重複ラベル無し）", () => {
    const tabSource = readFileSync(
      resolve(process.cwd(), "src/features/timeline/KeyframeInspectorTab.tsx"),
      "utf8",
    );
    const storeSource = readFileSync(
      resolve(process.cwd(), "src/features/timeline/keyframeMotionPresetStore.ts"),
      "utf8",
    );

    // 10px 未満文字・disabled:opacity・裸 hover:brightness・固定 UI hex ゼロ
    expect(tabSource.match(/text-\[[0-9](?:\.[0-9]+)?px\]/g) ?? []).toEqual([]);
    expect(tabSource.match(/disabled:opacity-/g) ?? []).toEqual([]);
    expect(tabSource.match(/hover:brightness-/g) ?? []).toEqual([]);
    expect(tabSource.match(/(?:bg|text|border)-\[#[0-9a-fA-F]{3,8}\]/g) ?? []).toEqual([]);
    expect(storeSource.match(/#[0-9a-fA-F]{3,8}/g) ?? []).toEqual([]);

    keyframeMotionPresetActions.savePreset(
      "登場ズームフェード",
      "テストメモ",
      [
        { id: "kf_p1", property: "zoom", timeMs: 0, value: 1.0, easing: "ease_out" },
        { id: "kf_p2", property: "opacity", timeMs: 1000, value: 0.5, easing: "hold" },
      ],
      1000,
    );

    const clip = makeClip("clip_render", 2000, [
      { id: "kf_r1", property: "zoom", timeMs: 0, value: 1.0, easing: "hold" },
      { id: "kf_r2", property: "zoom", timeMs: 1000, value: 1.4, easing: "ease_out" },
    ]);
    const html = renderToStaticMarkup(
      createElement(KeyframeInspectorTab, {
        studio: makeMockStudio(0),
        selectedClip: clip,
      }),
    );

    expect(html).toContain('data-testid="keyframe-motion-ops-bar"');
    expect(html).toContain('data-testid="keyframe-motion-presets-section"');
    expect(html).toContain("登場ズームフェード");
    expect(html).toContain("テストメモ");
    expect(html).toContain("停止");
    expect(html).not.toContain("kmp-");
    expect(html).not.toContain("text-[8px]");
    expect(html).not.toContain("text-[9px]");
  });
});
