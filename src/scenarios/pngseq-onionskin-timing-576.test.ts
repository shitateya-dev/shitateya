import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { OnionSkinPanel } from "../features/photo/OnionSkinPanel";
import { resolveCurrentDrawing } from "../features/photo/onionSkinEngine";
import {
  getOnionSkinState,
  onionSkinActions,
  resolveProjectOnionSkin,
  resolveProjectOnionSkinHistory,
} from "../features/photo/onionSkinStore";
import { ImageSequencePanel } from "../features/timeline/ImageSequencePanel";
import {
  buildImageSequencePlaybackFrames,
  computeImageSequenceTimingSummary,
  findAdjacentMissingSlotPlaybackIndex,
  planTransparentPngSequenceExport,
} from "../features/timeline/imageSequenceEngine";
import {
  getImageSequenceState,
  imageSequenceStoreActions,
} from "../features/timeline/imageSequenceStore";

function requireDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

afterEach(() => {
  imageSequenceStoreActions.reset(true);
  onionSkinActions.resetAllForTest(true);
});

describe("Issue #576: 透過PNG連番のコマ打ち・プレビュー・欠番ジャンプとオニオンスキンのコマ複製・整理", () => {
  it("シナリオ1: 1/2/3コマ打ち・逆再生・ループ回数の変更で総再生コマ数と総尺が即時更新され、書き出し計画・再読込・解除も連動する", () => {
    const imported = requireDefined(
      imageSequenceStoreActions.importFromPaths(
        ["walk_0001.png", "walk_0002.png", "walk_0004.png"],
        { clipId: "seq_walk", name: "歩行テスト" },
      ),
      "imported",
    );
    expect(imported.totalSlots).toBe(4);
    expect(imported.missingIndices).toEqual([3]);

    // 1コマ打ち -> 2コマ打ち -> 3コマ打ち
    expect(computeImageSequenceTimingSummary(imported, 24)).toMatchObject({
      holdFrames: 1,
      totalPlaybackFrames: 4,
    });
    expect(computeImageSequenceTimingSummary(imported, 24).durationSec).toBeCloseTo(4 / 24, 3);

    const on2s = requireDefined(
      imageSequenceStoreActions.setTiming("seq_walk", { holdFrames: 2 }),
      "on2s",
    );
    expect(computeImageSequenceTimingSummary(on2s, 24)).toMatchObject({
      holdFrames: 2,
      totalPlaybackFrames: 8,
    });
    expect(computeImageSequenceTimingSummary(on2s, 24).durationSec).toBeCloseTo(8 / 24, 3);

    const on3s = requireDefined(
      imageSequenceStoreActions.setTiming("seq_walk", { holdFrames: 3 }),
      "on3s",
    );
    expect(computeImageSequenceTimingSummary(on3s, 24)).toMatchObject({
      holdFrames: 3,
      totalPlaybackFrames: 12,
    });
    expect(computeImageSequenceTimingSummary(on3s, 24).durationSec).toBeCloseTo(0.5, 3);

    // 2コマ打ち × ループ3回 × 逆再生 = 24コマ (1.00s)
    const looped = requireDefined(
      imageSequenceStoreActions.setTiming("seq_walk", {
        holdFrames: 2,
        loopCount: 3,
        reverse: true,
      }),
      "looped",
    );
    const summary = computeImageSequenceTimingSummary(looped, 24);
    expect(summary).toMatchObject({
      holdFrames: 2,
      loopCount: 3,
      reverse: true,
      singleCycleFrames: 8,
      totalPlaybackFrames: 24,
    });
    expect(summary.durationSec).toBeCloseTo(1.0, 3);

    // 書き出し計画も 24 コマへ連動
    const exportPlan = planTransparentPngSequenceExport(looped, { outputDir: "./out" });
    expect(exportPlan.frameCount).toBe(24);
    expect(exportPlan.plannedPaths).toHaveLength(24);

    // 逆再生時は先頭フレームが末尾スロット #4 から始まる
    const frames = buildImageSequencePlaybackFrames(looped);
    expect(frames).toHaveLength(24);
    expect(frames[0].slot.number).toBe(4);
    expect(frames[1].slot.number).toBe(4);
    expect(frames[2].slot.number).toBe(3);

    // 再読込（hydrateFromTimelineClips）後もタイミング設定を復元
    imageSequenceStoreActions.reset();
    imageSequenceStoreActions.hydrateFromTimelineClips([
      {
        id: "v2",
        clips: [
          {
            id: "seq_walk",
            name: "歩行テスト",
            imageSequence: {
              prefix: "walk_",
              padWidth: 4,
              startNumber: 1,
              endNumber: 4,
              totalSlots: 4,
              frames: imported.frames,
              missingIndices: [3],
              gapPolicy: "leave_blank",
              substitutePath: null,
            },
          },
        ],
      },
    ]);
    const hydrated = getImageSequenceState().sequences.find((s) => s.clipId === "seq_walk");
    expect(hydrated).toMatchObject({ holdFrames: 2, loopCount: 3, reverse: true });

    // 連番解除
    expect(imageSequenceStoreActions.removeSequence("seq_walk")).toBe(true);
    expect(getImageSequenceState().sequences).toHaveLength(0);
    expect(getImageSequenceState().selectedClipId).toBeNull();
  });

  it("シナリオ2: 欠番ジャンプ・逆再生時の直前保持方向・欠番ポリシー即時反映が整合し、SSRにプレビュー要素が出力される", () => {
    const spec = requireDefined(
      imageSequenceStoreActions.importFromPaths(
        ["cut_01.png", "cut_02.png", "cut_04.png", "cut_05.png"],
        { clipId: "seq_gap", name: "欠番確認" },
      ),
      "spec",
    );
    const on2s = requireDefined(
      imageSequenceStoreActions.setTiming("seq_gap", { holdFrames: 2 }),
      "on2s",
    );
    const playback = buildImageSequencePlaybackFrames(on2s);

    // 通常順: 0..1=#1, 2..3=#2, 4..5=#3(欠番), 6..7=#4, 8..9=#5
    const nextMissing = requireDefined(
      findAdjacentMissingSlotPlaybackIndex(playback, 0, "next"),
      "nextMissing",
    );
    expect(nextMissing).toBe(4);
    expect(playback[nextMissing].slot).toMatchObject({
      number: 3,
      kind: "blank",
      isMissingSlot: true,
    });
    expect(findAdjacentMissingSlotPlaybackIndex(playback, 8, "prev")).toBe(5);
    expect(findAdjacentMissingSlotPlaybackIndex(playback, 4, "next")).toBeNull();

    // 「直前の絵で補う」— 通常順は #2、逆再生時は再生順で直前となる #4 で補完
    const heldForward = requireDefined(
      imageSequenceStoreActions.setGapPolicy("seq_gap", "hold_previous"),
      "heldForward",
    );
    const fwdSlot = buildImageSequencePlaybackFrames(heldForward).find(
      (f) => f.slot.number === 3,
    )?.slot;
    expect(fwdSlot).toMatchObject({ kind: "hold_previous", heldFromNumber: 2 });

    const heldReverse = requireDefined(
      imageSequenceStoreActions.setTiming("seq_gap", { reverse: true }),
      "heldReverse",
    );
    const revSlot = buildImageSequencePlaybackFrames(heldReverse).find(
      (f) => f.slot.number === 3,
    )?.slot;
    expect(revSlot).toMatchObject({ kind: "hold_previous", heldFromNumber: 4 });

    // 「指定画像で補う」
    const subSpec = requireDefined(
      imageSequenceStoreActions.setGapPolicy("seq_gap", "substitute_path", "fill_gap.png"),
      "subSpec",
    );
    const subSlot = buildImageSequencePlaybackFrames(subSpec).find(
      (f) => f.slot.number === 3,
    )?.slot;
    expect(subSlot).toMatchObject({ kind: "substitute", path: "fill_gap.png" });

    // SSR 確認
    const html = renderToStaticMarkup(
      createElement(ImageSequencePanel, {
        studio: { timeline: { fps: 24, tracks: [] } } as unknown as StudioStateController,
        selectedClip: null,
        initialOpen: true,
      }),
    );
    expect(html).toContain('data-testid="image-sequence-timing-controls"');
    expect(html).toContain('data-testid="image-sequence-preview-card"');
    expect(html).toContain('data-testid="image-sequence-clear-btn"');
    expect(html).toContain('data-testid="image-sequence-jump-prev-missing-btn"');
    expect(html).toContain('data-testid="image-sequence-jump-next-missing-btn"');
    expect(spec.clipId).toBe("seq_gap");
  });

  it("シナリオ3: オニオンスキンで独立描画IDの複製（元絵非汚染）・順序入替・削除とUndo/Redo復元が正確に動作する", () => {
    const pid = "proj_576";
    onionSkinActions.loadTurnaroundSample(pid);
    onionSkinActions.setCurrentFrameIndex(0, pid);
    const initial = resolveProjectOnionSkin(getOnionSkinState(), pid);
    const initialFrameCount = initial.frames.length;
    const firstFrame = initial.frames[0];
    const firstDrawing = requireDefined(resolveCurrentDrawing(initial), "firstDrawing");
    expect(firstDrawing.drawingId).toBe(firstFrame.drawingId);

    // 1. 現在コマを複製 -> 独立 drawingId で直後に追加され、選択も移動
    const afterDup = onionSkinActions.duplicateCurrentDrawingAfterCurrent(pid);
    expect(afterDup.frames).toHaveLength(initialFrameCount + 1);
    expect(afterDup.currentFrameIndex).toBe(1);
    const dupDrawing = requireDefined(resolveCurrentDrawing(afterDup), "dupDrawing");
    expect(dupDrawing.drawingId).not.toBe(firstDrawing.drawingId);
    expect(dupDrawing.strokes).toHaveLength(firstDrawing.strokes.length);

    // 複製先へ描き足しても複製元は一切変わらない
    const afterPaintDup = onionSkinActions.appendStrokeToCurrentDrawing(
      [
        { x: 10, y: 10, pressure: 0.7 },
        { x: 40, y: 30, pressure: 0.8 },
      ],
      pid,
    );
    expect(afterPaintDup.drawings[dupDrawing.drawingId].strokes).toHaveLength(
      firstDrawing.strokes.length + 1,
    );
    expect(afterPaintDup.drawings[firstDrawing.drawingId].strokes).toHaveLength(
      firstDrawing.strokes.length,
    );

    // 2. 前へ移動（1 -> 0）& 後ろへ移動（0 -> 1）
    const afterMovePrev = onionSkinActions.moveCurrentFrame("prev", pid);
    expect(afterMovePrev.currentFrameIndex).toBe(0);
    expect(afterMovePrev.frames[0].drawingId).toBe(dupDrawing.drawingId);

    const afterMoveNext = onionSkinActions.moveCurrentFrame("next", pid);
    expect(afterMoveNext.currentFrameIndex).toBe(1);
    expect(afterMoveNext.frames[1].drawingId).toBe(dupDrawing.drawingId);

    // 3. 削除 -> Undo で復元 -> Redo で再削除
    const afterDelete = onionSkinActions.deleteCurrentFrame(pid);
    expect(afterDelete.frames).toHaveLength(initialFrameCount);
    expect(resolveProjectOnionSkinHistory(getOnionSkinState(), pid).past.length).toBeGreaterThan(0);

    expect(onionSkinActions.undo(pid)).toBe(true);
    const afterUndoDelete = resolveProjectOnionSkin(getOnionSkinState(), pid);
    expect(afterUndoDelete.frames).toHaveLength(initialFrameCount + 1);
    expect(afterUndoDelete.frames[1].drawingId).toBe(dupDrawing.drawingId);

    expect(onionSkinActions.redo(pid)).toBe(true);
    expect(resolveProjectOnionSkin(getOnionSkinState(), pid).frames).toHaveLength(
      initialFrameCount,
    );

    // SSR 確認
    const html = renderToStaticMarkup(createElement(OnionSkinPanel, { projectId: pid }));
    expect(html).toContain('data-testid="onion-skin-duplicate-frame-btn"');
    expect(html).toContain('data-testid="onion-skin-move-prev-btn"');
    expect(html).toContain('data-testid="onion-skin-move-next-btn"');
    expect(html).toContain('data-testid="onion-skin-delete-frame-btn"');
  });

  it("シナリオ4: 欠番0件・異常値クランプ・未読込・残り1コマ保護・端位置ガード（負の検証）", () => {
    // 欠番0件の連番では欠番ジャンプが null
    const clean = requireDefined(
      imageSequenceStoreActions.importFromPaths(["ok_1.png", "ok_2.png", "ok_3.png"], {
        clipId: "seq_clean",
      }),
      "clean",
    );
    const cleanFrames = buildImageSequencePlaybackFrames(clean);
    expect(findAdjacentMissingSlotPlaybackIndex(cleanFrames, 0, "next")).toBeNull();
    expect(findAdjacentMissingSlotPlaybackIndex(cleanFrames, 2, "prev")).toBeNull();

    // 異常なコマ打ち・ループ値は安全範囲へクランプ
    const clampedLow = requireDefined(
      imageSequenceStoreActions.setTiming("seq_clean", {
        holdFrames: 0,
        loopCount: -5,
      }),
      "clampedLow",
    );
    expect(clampedLow.holdFrames).toBe(1);
    expect(clampedLow.loopCount).toBe(1);

    const clampedHigh = requireDefined(
      imageSequenceStoreActions.setTiming("seq_clean", {
        holdFrames: 9,
        loopCount: 99,
      }),
      "clampedHigh",
    );
    expect(clampedHigh.holdFrames).toBe(3);
    expect(clampedHigh.loopCount).toBe(20);

    // 未読込・存在しない clipId は安全に無操作
    expect(imageSequenceStoreActions.setTiming("missing_clip", { holdFrames: 2 })).toBeNull();
    expect(imageSequenceStoreActions.removeSequence("missing_clip")).toBe(false);

    // オニオンスキン: 残り 1 コマまで削除してから削除保護 & 先頭/末尾の並替ガードを確認
    const pid = "proj_guard";
    onionSkinActions.loadTurnaroundSample(pid);
    for (let i = 0; i < 10; i += 1) {
      onionSkinActions.deleteCurrentFrame(pid);
    }
    const single = resolveProjectOnionSkin(getOnionSkinState(), pid);
    expect(single.frames).toHaveLength(1);
    const afterDel = onionSkinActions.deleteCurrentFrame(pid);
    expect(afterDel.frames).toHaveLength(1);
    const afterPrev = onionSkinActions.moveCurrentFrame("prev", pid);
    expect(afterPrev.currentFrameIndex).toBe(0);
    const afterNext = onionSkinActions.moveCurrentFrame("next", pid);
    expect(afterNext.currentFrameIndex).toBe(0);
  });
});
