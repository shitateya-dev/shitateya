import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { MonitorTransformOverlay } from "../features/timeline/MonitorTransformOverlay";
import { ParentAnchorSection } from "../features/timeline/ParentAnchorSection";
import {
  ANCHOR_PRESETS,
  detectParentCycleInTimeline,
  evaluateClipWorldTransformAtMs,
  transformPointAffine2D,
} from "../features/timeline/parentAnchorMath";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

function findClip(
  timeline: {
    tracks: { clips: TimelineClipDto_Serialize[] }[];
  },
  clipId: string,
): TimelineClipDto_Serialize {
  for (const track of timeline.tracks) {
    const found = track.clips.find((c) => c.id === clipId);
    if (found) return found;
  }
  throw new Error(`Clip not found: ${clipId}`);
}

describe("Issue #486: レイヤーの親子関係・支点（Anchor Point）利用者シナリオ", () => {
  it("親商品の移動・拡大・回転に子針の根元支点が外れず追従し、連動解除の姿勢維持・Undo復元・循環拒否が動作する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "商品紹介15秒（親子・支点）",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const projectId = project.id;

    await client.addTimelineTrack({
      projectId,
      id: "v3",
      name: "Video 3 (Sub)",
      kind: "video",
    });

    // 親クリップ（商品）: 0s -> 15s で移動 + 拡大 + 回転
    await client.addTimelineClip({
      projectId,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "product",
        name: "商品ボトル",
        sourcePath: "demo://product.png",
        startMs: 0,
        durationMs: 15000,
        sourceInMs: 0,
        transform: {
          ...DEFAULT_CLIP_TRANSFORM,
          zoom: 0.45,
          panX: -0.15,
          panY: -0.1,
          rotationDeg: -20,
        },
        adjustment: ZERO_CLIP_ADJUSTMENT,
        transitionIn: null,
        keyframes: [
          { id: "px0", property: "pan_x", timeMs: 0, value: -0.15, easing: "linear" },
          { id: "px1", property: "pan_x", timeMs: 15000, value: 0.15, easing: "linear" },
          { id: "py0", property: "pan_y", timeMs: 0, value: -0.1, easing: "linear" },
          { id: "py1", property: "pan_y", timeMs: 15000, value: 0.12, easing: "linear" },
          { id: "pz0", property: "zoom", timeMs: 0, value: 0.45, easing: "linear" },
          { id: "pz1", property: "zoom", timeMs: 15000, value: 0.65, easing: "linear" },
          { id: "pr0", property: "rotation", timeMs: 0, value: -20, easing: "linear" },
          { id: "pr1", property: "rotation", timeMs: 15000, value: 40, easing: "linear" },
        ],
        effects: [],
        volumeDb: 0,
        muted: true,
      },
    });

    // 子クリップ（針）: 親商品上の取り付け位置 (0.25, 0.0)、独立回転 0° -> 300°
    await client.addTimelineClip({
      projectId,
      trackId: "v2",
      placementMode: "exact",
      clip: {
        id: "needle",
        name: "回転する針",
        sourcePath: "demo://needle.png",
        startMs: 0,
        durationMs: 15000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM, zoom: 0.55, panX: 0.25, panY: 0, rotationDeg: 0 },
        adjustment: ZERO_CLIP_ADJUSTMENT,
        transitionIn: null,
        keyframes: [
          { id: "nr0", property: "rotation", timeMs: 0, value: 0, easing: "linear" },
          { id: "nr1", property: "rotation", timeMs: 15000, value: 300, easing: "linear" },
        ],
        effects: [],
        volumeDb: 0,
        muted: true,
      },
    });

    // 針の支点を左端 (-0.5, 0.0) に設定し、親を「商品ボトル」へ設定
    await client.setClipAnchor?.({
      projectId,
      clipId: "needle",
      anchorX: -0.5,
      anchorY: 0,
      preserveVisualPosition: false,
      atTimeMs: 0,
    });
    const parentedTl = await client.setClipParent?.({
      projectId,
      clipId: "needle",
      parentClipId: "product",
      preserveVisualPose: false,
      atTimeMs: 0,
    });
    expect(parentedTl).toBeDefined();
    if (!parentedTl) return;

    // 1. 0s / 4s / 8s / 12s / 14.5s の全サンプル時刻で根元支点が親の取付位置へ厳密一致し、独立回転角が合成される
    const cw = 1280;
    const ch = 720;
    for (const timeMs of [0, 4000, 8000, 12000, 14500]) {
      const product = findClip(parentedTl, "product");
      const needle = findClip(parentedTl, "needle");
      const pEval = evaluateClipWorldTransformAtMs(parentedTl, product, timeMs, cw, ch);
      const nEval = evaluateClipWorldTransformAtMs(parentedTl, needle, timeMs, cw, ch);
      const attachRel = transformPointAffine2D(pEval.worldMatrix, 0.25 * cw, 0);
      const expectedAttachX = cw * 0.5 + attachRel.x;
      const expectedAttachY = ch * 0.5 + attachRel.y;

      expect(
        Math.hypot(
          nEval.worldAnchorPx.x - expectedAttachX,
          nEval.worldAnchorPx.y - expectedAttachY,
        ),
      ).toBeLessThan(1e-4);
      const ratio = timeMs / 15000;
      const expectedParentRot = -20 + 60 * ratio;
      const expectedNeedleLocalRot = 300 * ratio;
      expect(nEval.continuousRotationDeg).toBeCloseTo(
        expectedParentRot + expectedNeedleLocalRot,
        3,
      );
    }

    // 2. 6 秒地点で連動解除（姿勢保持）→ 見た目（位置・支点・拡大・回転）が飛ばないこと
    const unparentMs = 6000;
    const beforeUnparentEval = evaluateClipWorldTransformAtMs(
      parentedTl,
      findClip(parentedTl, "needle"),
      unparentMs,
      cw,
      ch,
    );
    const unparentedTl = await client.setClipParent?.({
      projectId,
      clipId: "needle",
      parentClipId: null,
      preserveVisualPose: true,
      atTimeMs: unparentMs,
    });
    expect(unparentedTl).toBeDefined();
    if (!unparentedTl) return;

    const unparentedNeedle = findClip(unparentedTl, "needle");
    expect(unparentedNeedle.parentClipId ?? null).toBeNull();
    const afterUnparentEval = evaluateClipWorldTransformAtMs(
      unparentedTl,
      unparentedNeedle,
      unparentMs,
      cw,
      ch,
    );
    expect(
      Math.hypot(
        afterUnparentEval.worldAnchorPx.x - beforeUnparentEval.worldAnchorPx.x,
        afterUnparentEval.worldAnchorPx.y - beforeUnparentEval.worldAnchorPx.y,
      ),
    ).toBeLessThan(1e-3);
    expect(
      Math.hypot(
        afterUnparentEval.worldCenterPx.x - beforeUnparentEval.worldCenterPx.x,
        afterUnparentEval.worldCenterPx.y - beforeUnparentEval.worldCenterPx.y,
      ),
    ).toBeLessThan(1e-3);
    expect(afterUnparentEval.worldTransform.zoom).toBeCloseTo(
      beforeUnparentEval.worldTransform.zoom ?? 1,
      4,
    );
    expect(afterUnparentEval.continuousRotationDeg).toBeCloseTo(
      beforeUnparentEval.continuousRotationDeg,
      3,
    );

    // 12 秒地点では連動解除済みのため親の移動に追従しない
    const detachedAt12s = evaluateClipWorldTransformAtMs(
      unparentedTl,
      unparentedNeedle,
      12000,
      cw,
      ch,
    );
    const parentedAt12s = evaluateClipWorldTransformAtMs(
      parentedTl,
      findClip(parentedTl, "needle"),
      12000,
      cw,
      ch,
    );
    expect(
      Math.hypot(
        detachedAt12s.worldAnchorPx.x - parentedAt12s.worldAnchorPx.x,
        detachedAt12s.worldAnchorPx.y - parentedAt12s.worldAnchorPx.y,
      ),
    ).toBeGreaterThan(20);

    // Undo で親子連動が完全復元される
    await client.undoProject(projectId);
    const undoneTl = await client.getTimeline(projectId);
    const undoneNeedle = findClip(undoneTl, "needle");
    expect(undoneNeedle.parentClipId).toBe("product");
    const undoneAt12s = evaluateClipWorldTransformAtMs(undoneTl, undoneNeedle, 12000, cw, ch);
    expect(
      Math.hypot(
        undoneAt12s.worldAnchorPx.x - parentedAt12s.worldAnchorPx.x,
        undoneAt12s.worldAnchorPx.y - parentedAt12s.worldAnchorPx.y,
      ),
    ).toBeLessThan(1e-4);

    // 3. 自己循環・相互循環・3 段循環が日本語理由付きで拒否され状態が変わらない
    await client.addTimelineClip({
      projectId,
      trackId: "v3",
      placementMode: "exact",
      clip: {
        id: "sub_arrow",
        name: "説明矢印",
        sourcePath: "demo://arrow.png",
        startMs: 0,
        durationMs: 15000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: ZERO_CLIP_ADJUSTMENT,
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: true,
      },
    });
    const chainTl = await client.setClipParent?.({
      projectId,
      clipId: "sub_arrow",
      parentClipId: "needle",
      preserveVisualPose: false,
      atTimeMs: 0,
    });
    expect(chainTl).toBeDefined();
    if (!chainTl) return;

    const selfCycleReason = detectParentCycleInTimeline(chainTl, "product", "product");
    expect(selfCycleReason).toContain("自己循環");
    const mutualCycleReason = detectParentCycleInTimeline(chainTl, "product", "needle");
    expect(mutualCycleReason).toContain("循環");
    const threeHopCycleReason = detectParentCycleInTimeline(chainTl, "product", "sub_arrow");
    expect(threeHopCycleReason).toContain("循環");

    await expect(
      client.setClipParent?.({
        projectId,
        clipId: "product",
        parentClipId: "product",
        preserveVisualPose: true,
        atTimeMs: 0,
      }),
    ).rejects.toThrow(/自己循環|自身/);

    await expect(
      client.setClipParent?.({
        projectId,
        clipId: "product",
        parentClipId: "sub_arrow",
        preserveVisualPose: true,
        atTimeMs: 0,
      }),
    ).rejects.toThrow(/循環/);

    const afterCycleTl = await client.getTimeline(projectId);
    expect(findClip(afterCycleTl, "product").parentClipId ?? null).toBeNull();
    expect(findClip(afterCycleTl, "needle").parentClipId).toBe("product");
    expect(findClip(afterCycleTl, "sub_arrow").parentClipId).toBe("needle");
  });

  it("インスペクタの支点・親子連動セクションとモニター支点クロスヘアが正しく描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "UI検証プロジェクト",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const projectId = project.id;

    await client.addTimelineClip({
      projectId,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "product",
        name: "商品ボトル",
        sourcePath: "demo://product.png",
        startMs: 0,
        durationMs: 15000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM, panX: 0.1, zoom: 0.5, rotationDeg: 15 },
        adjustment: ZERO_CLIP_ADJUSTMENT,
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: true,
      },
    });
    await client.addTimelineClip({
      projectId,
      trackId: "v2",
      placementMode: "exact",
      clip: {
        id: "needle",
        name: "回転する針",
        sourcePath: "demo://needle.png",
        startMs: 0,
        durationMs: 15000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM, panX: 0.25, zoom: 0.5 },
        adjustment: ZERO_CLIP_ADJUSTMENT,
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: true,
      },
    });
    await client.setClipAnchor?.({
      projectId,
      clipId: "needle",
      anchorX: -0.5,
      anchorY: 0,
      preserveVisualPosition: false,
      atTimeMs: 0,
    });
    const timeline = await client.setClipParent?.({
      projectId,
      clipId: "needle",
      parentClipId: "product",
      preserveVisualPose: false,
      atTimeMs: 0,
    });
    expect(timeline).toBeDefined();
    if (!timeline) return;

    const v2Track = timeline.tracks.find((t) => t.id === "v2") ?? null;
    const needleClip = findClip(timeline, "needle");
    const mockStudio = {
      project: { ...project, canUndo: true },
      timeline,
      playheadMs: 3000,
      selectedTrackId: "v2",
      selectedClipId: "needle",
      density: "desktop",
      undo: async () => {},
      redo: async () => {},
      setClipAnchor: async () => null,
      setClipParent: async () => null,
      selectClip: () => {},
      clearClipSelection: () => {},
      setPlayheadMs: () => {},
      updateSelectedClipTransform: async () => {},
      updateSelectedClipAdjustment: async () => {},
      setSelectedClipTransition: async () => {},
      splitClipAtPlayhead: async () => {},
      removeSelectedTimelineClip: async () => {},
    } as unknown as StudioStateController;

    // 独立セクションの SSR 確認
    const sectionHtml = renderToStaticMarkup(
      createElement(ParentAnchorSection, {
        studio: mockStudio,
        selectedTrack: v2Track,
        selectedClip: needleClip,
      }),
    );
    expect(sectionHtml).toContain("支点・親子連動");
    expect(sectionHtml).toContain("親: 商品ボトル");
    expect(sectionHtml).toContain("連動解除（姿勢を保持）");
    expect(sectionHtml).toContain("循環不可");
    for (const preset of ANCHOR_PRESETS) {
      expect(sectionHtml).toContain(`parent-anchor-preset-${preset.id}`);
    }

    // TimelineInspector 統合確認
    const inspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: mockStudio }),
    );
    expect(inspectorHtml).toContain('data-testid="parent-anchor-section"');

    // MonitorTransformOverlay 上の支点クロスヘア位置確認
    const canvasRect = { left: 40, top: 20, width: 640, height: 360 };
    const expectedWorld = evaluateClipWorldTransformAtMs(
      timeline,
      needleClip,
      3000,
      canvasRect.width,
      canvasRect.height,
    );
    const overlayHtml = renderToStaticMarkup(
      createElement(MonitorTransformOverlay, {
        enabled: true,
        canvasRect,
        frameWidth: 1280,
        frameHeight: 720,
        playheadMs: 3000,
        timeline,
        selectedClip: needleClip,
        activeSubtitleCues: [],
        onCommitClipTransform: () => {},
        onCommitSubtitleCue: () => {},
      }),
    );
    expect(overlayHtml).toContain('data-testid="monitor-transform-pivot-crosshair"');
    expect(overlayHtml).toContain('data-custom-anchor="true"');
    expect(overlayHtml).toContain(
      `translate(${canvasRect.left + expectedWorld.worldAnchorPx.x}, ${canvasRect.top + expectedWorld.worldAnchorPx.y})`,
    );
  });
});
