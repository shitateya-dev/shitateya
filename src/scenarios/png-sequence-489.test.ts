import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { ImageSequencePanel } from "../features/timeline/ImageSequencePanel";
import {
  buildImageSequenceFromPaths,
  createSampleGapSequencePaths,
  listAllResolvedSequenceSlots,
  planTransparentPngSequenceExport,
  replaceSequenceFrame,
} from "../features/timeline/imageSequenceEngine";
import {
  getImageSequenceState,
  imageSequenceStoreActions,
} from "../features/timeline/imageSequenceStore";

function createMockStudio(): StudioStateController {
  return {
    timeline: {
      projectId: "proj-489",
      width: 1920,
      height: 1080,
      fps: 24,
      totalDurationMs: 1000,
      activeMixPreset: "full_mix",
      audibleTrackIds: [],
      tracks: [
        {
          id: "v1",
          name: "Video 1 (Main)",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [],
        },
        {
          id: "v2",
          name: "Video 2 (Overlay)",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [],
        },
      ],
      duckingRules: [],
      revision: 1,
    },
  } as unknown as StudioStateController;
}

describe("Issue #489: 透過PNG連番の自然順読み込み・欠番検知・1枚差し替え・透過書き戻しシナリオ", () => {
  beforeEach(() => {
    imageSequenceStoreActions.setIpcBridge(null);
    imageSequenceStoreActions.reset();
  });

  it("自然数値順で 1, 2, 10 を並べ、欠番 [3, 5] を詰めずに総尺 10 コマを維持する（ゼロ埋めあり/なし両対応）", () => {
    const scrambled = createSampleGapSequencePaths();
    expect(scrambled[1]).toBe("cel_10.png");

    const seq = buildImageSequenceFromPaths(scrambled);
    expect(seq.startNumber).toBe(1);
    expect(seq.endNumber).toBe(10);
    expect(seq.totalSlots).toBe(10);
    expect(seq.frames.map((f) => f.number)).toEqual([1, 2, 4, 6, 7, 8, 9, 10]);
    expect(seq.missingIndices).toEqual([3, 5]);
    expect(seq.gapPolicy).toBe("leave_blank");

    const padded = buildImageSequenceFromPaths([
      "/shots/cell_0010.png",
      "/shots/cell_0001.png",
      "/shots/cell_0002.png",
    ]);
    expect(padded.padWidth).toBe(4);
    expect(padded.totalSlots).toBe(10);
    expect(padded.missingIndices).toEqual([3, 4, 5, 6, 7, 8, 9]);
  });

  it("欠番ポリシー（空ける / 直前の絵で補う / 指定画像で補う）の切替と 1 枚差し替え時に他コマが不変である", () => {
    const importSpy = vi.fn().mockResolvedValue(undefined);
    const gapSpy = vi.fn().mockResolvedValue(undefined);
    const replaceSpy = vi.fn().mockResolvedValue(undefined);
    imageSequenceStoreActions.setIpcBridge({
      importImageSequenceClip: importSpy,
      setClipImageSequenceGapPolicy: gapSpy,
      replaceClipImageSequenceFrame: replaceSpy,
    });

    const imported = imageSequenceStoreActions.importFromPaths(createSampleGapSequencePaths(), {
      clipId: "seq_cel_demo",
      name: "作画セル連番",
    });
    expect(imported).not.toBeNull();
    if (!imported) throw new Error("expected imported sequence");
    expect(importSpy).toHaveBeenCalledTimes(1);

    // 1. LeaveBlank: #3 and #5 are blank
    const blankSlots = listAllResolvedSequenceSlots(imported);
    expect(blankSlots).toHaveLength(10);
    expect(blankSlots[2]).toMatchObject({ number: 3, kind: "blank", isMissingSlot: true });
    expect(blankSlots[4]).toMatchObject({ number: 5, kind: "blank", isMissingSlot: true });

    // 2. HoldPrevious: #3 holds #2, #5 holds #4
    const held = imageSequenceStoreActions.setGapPolicy("seq_cel_demo", "hold_previous");
    expect(held).not.toBeNull();
    if (!held) throw new Error("expected held sequence");
    expect(gapSpy).toHaveBeenCalledWith({
      clipId: "seq_cel_demo",
      gapPolicy: "hold_previous",
      substitutePath: null,
    });
    const heldSlots = listAllResolvedSequenceSlots(held);
    expect(heldSlots[2]).toMatchObject({
      number: 3,
      kind: "hold_previous",
      heldFromNumber: 2,
      path: "cel_2.png",
    });
    expect(heldSlots[4]).toMatchObject({
      number: 5,
      kind: "hold_previous",
      heldFromNumber: 4,
      path: "cel_4.png",
    });

    // 3. SubstitutePath: #3 and #5 use explicit substitute PNG
    const sub = imageSequenceStoreActions.setGapPolicy(
      "seq_cel_demo",
      "substitute_path",
      "gap_fill.png",
    );
    expect(sub).not.toBeNull();
    if (!sub) throw new Error("expected substitute sequence");
    const subSlots = listAllResolvedSequenceSlots(sub);
    expect(subSlots[2]).toMatchObject({ number: 3, kind: "substitute", path: "gap_fill.png" });
    expect(subSlots[4]).toMatchObject({ number: 5, kind: "substitute", path: "gap_fill.png" });

    // 4. Replace ONLY #4 -> #1, #2, #10 are completely unchanged
    const replaced = imageSequenceStoreActions.replaceFrame("seq_cel_demo", 4, "cel_4_fixed.png");
    expect(replaced).not.toBeNull();
    if (!replaced) throw new Error("expected replaced sequence");
    expect(replaceSpy).toHaveBeenCalledWith({
      clipId: "seq_cel_demo",
      frameNumber: 4,
      newPath: "cel_4_fixed.png",
    });
    expect(replaced.frames.find((f) => f.number === 1)?.path).toBe("cel_1.png");
    expect(replaced.frames.find((f) => f.number === 2)?.path).toBe("cel_2.png");
    expect(replaced.frames.find((f) => f.number === 4)?.path).toBe("cel_4_fixed.png");
    expect(replaced.frames.find((f) => f.number === 10)?.path).toBe("cel_10.png");
    expect(replaced.missingIndices).toEqual([3, 5]);

    // 5. Replacing missing slot #3 fills the gap without shifting any sibling frame
    const filled = replaceSequenceFrame(replaced, 3, "cel_3_drawn.png");
    expect(filled.missingIndices).toEqual([5]);
    expect(filled.totalSlots).toBe(10);
    expect(filled.frames.find((f) => f.number === 10)?.path).toBe("cel_10.png");
  });

  it("透過PNG連番の書き出し計画→別新規作品への再読込で枚数と番号順序が一致し、UIパネルに欠番・操作要素が生IDなしで表示される", async () => {
    const seq = imageSequenceStoreActions.importFromPaths(createSampleGapSequencePaths(), {
      clipId: "seq_internal_id_999",
      name: "作画カットA",
    });
    expect(seq).not.toBeNull();
    if (!seq) throw new Error("expected imported sequence");

    const plan = planTransparentPngSequenceExport(seq, {
      outputDir: "/exports/take_a",
      prefix: "take_",
      startNumber: 1,
      padWidth: 4,
      transparentBackground: true,
    });
    expect(plan.frameCount).toBe(10);
    expect(plan.plannedPaths[0]).toBe("/exports/take_a/take_0001.png");
    expect(plan.plannedPaths[9]).toBe("/exports/take_a/take_0010.png");

    // Simulate re-importing exported sequence into a brand-new project
    const reimported = buildImageSequenceFromPaths(plan.plannedPaths);
    expect(reimported.totalSlots).toBe(10);
    expect(reimported.missingIndices).toEqual([]);
    expect(reimported.frames.map((f) => f.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const exportRes = await imageSequenceStoreActions.exportTransparentSequence(seq.clipId, {
      outputDir: "/exports/take_a",
      prefix: "take_",
      startNumber: 1,
      padWidth: 4,
      transparentBackground: true,
    });
    expect(exportRes?.frameCount).toBe(10);
    expect(getImageSequenceState().lastExportSummary).toContain("10 コマ");

    // Verify ImageSequencePanel renders missing alert, gap policy choices, slot list, and zero raw internal IDs
    const html = renderToStaticMarkup(
      createElement(ImageSequencePanel, {
        studio: createMockStudio(),
        selectedClip: null,
        initialOpen: true,
      }),
    );
    expect(html).toContain("透過PNG連番");
    expect(html).toContain("欠番を検知: #3, #5");
    expect(html).toContain("空ける（透明）");
    expect(html).toContain("直前の絵で補う");
    expect(html).toContain("指定画像で補う");
    expect(html).toContain("透過PNG連番を書き出す");
    expect(html).not.toContain("seq_internal_id_999");
  });
});
