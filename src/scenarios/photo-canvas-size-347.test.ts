import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { CanvasSizeModal, executeApplyCanvasResize } from "../features/photo/CanvasSizeModal";
import {
  CANVAS_ANCHOR_GRID,
  CANVAS_FILL_MODE_OPTIONS,
  type CanvasAnchor,
  computeAnchorGridDirectionArrows,
  computeCanvasResizePlan,
  findMatchingCanvasSizePreset,
  MAX_CANVAS_SIZE_PX,
  MIN_CANVAS_SIZE_PX,
  PHOTO_CANVAS_SIZE_PRESETS,
} from "../features/photo/canvasSizeEngine";
import { PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import {
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerTransform,
  resolveProjectCanvasExtensionFill,
} from "../features/photo/photoProStore";
import type { LayerTransformDto, ProjectSnapshotDto_Serialize } from "../generated/bindings";

function buildStudioForProject(
  projectRef: { current: ProjectSnapshotDto_Serialize },
  client: ReturnType<typeof createBrowserStudioClient>,
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1920,
    get project() {
      return projectRef.current;
    },
    timeline: null,
    selectedLayerId: projectRef.current.layers[projectRef.current.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    activeTool: "select",
    setActiveTool: noop,
    showRulers: true,
    setShowRulers: noop,
    compareBefore: false,
    setCompareBefore: noop,
    loadedImages: new Map(),
    histogram: null,
    setHistogram: noop,
    addLayerOfKind: asyncNoop,
    updateLayer: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    applyCrop: asyncNoop,
    updateProjectSettings: async (settings: {
      width: number;
      height: number;
      fps: number;
      backgroundHex?: string | null;
    }) => {
      const updated = await client.updateProjectSettings?.({
        projectId: projectRef.current.id,
        width: settings.width,
        height: settings.height,
        fps: settings.fps,
        ...(settings.backgroundHex ? { backgroundHex: settings.backgroundHex } : {}),
      });
      if (updated) {
        projectRef.current = updated.project;
      }
    },
  } as unknown as StudioStateController;
}

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Issue #347: 写真編集スタジオ 9点基準アンカー・キャンバスサイズ・余白変更・SNSサイズ変換シナリオ", () => {
  it("シナリオ 1: 9点基準アンカーすべての拡大・縮小オフセットと Photoshop 風方向矢印が正確に算出される", () => {
    const expectedExpandOffsets: Record<CanvasAnchor, readonly [number, number]> = {
      top_left: [0, 0],
      top_center: [200, 0],
      top_right: [400, 0],
      middle_left: [0, 100],
      center: [200, 100],
      middle_right: [400, 100],
      bottom_left: [0, 200],
      bottom_center: [200, 200],
      bottom_right: [400, 200],
    };

    for (const cell of CANVAS_ANCHOR_GRID) {
      const expandPlan = computeCanvasResizePlan({
        currentWidth: 1000,
        currentHeight: 1000,
        targetWidth: 1400,
        targetHeight: 1200,
        anchor: cell.id,
        fillMode: "transparent",
      });
      const [expX, expY] = expectedExpandOffsets[cell.id];
      expect(expandPlan.offsetX).toBe(expX);
      expect(expandPlan.offsetY).toBe(expY);
      expect(expandPlan.willExpand).toBe(true);
      expect(expandPlan.willCrop).toBe(false);

      const shrinkPlan = computeCanvasResizePlan({
        currentWidth: 1400,
        currentHeight: 1200,
        targetWidth: 1000,
        targetHeight: 1000,
        anchor: cell.id,
        fillMode: "solid",
        fillHex: "#141518",
      });
      expect(shrinkPlan.offsetX).toBe(-expX || 0);
      expect(shrinkPlan.offsetY).toBe(-expY || 0);
      expect(shrinkPlan.willCrop).toBe(true);
      expect(shrinkPlan.willExpand).toBe(false);
    }

    // 中央アンカー拡大時は周囲 8 マスすべてが外向き矢印になる
    const centerExpandArrows = computeAnchorGridDirectionArrows("center", 400, 200);
    expect(centerExpandArrows.find((c) => c.id === "center")?.isAnchor).toBe(true);
    expect(centerExpandArrows.find((c) => c.id === "top_left")).toMatchObject({
      dx: -1,
      dy: -1,
      kind: "expand",
    });
    expect(centerExpandArrows.find((c) => c.id === "bottom_right")).toMatchObject({
      dx: 1,
      dy: 1,
      kind: "expand",
    });

    // 左上アンカー縮小時は隣接セルが左上（アンカー側）を向く内向き矢印になる
    const topLeftShrinkArrows = computeAnchorGridDirectionArrows("top_left", -200, -100);
    expect(topLeftShrinkArrows.find((c) => c.id === "top_center")).toMatchObject({
      dx: -1,
      dy: 0,
      kind: "shrink",
    });
    expect(topLeftShrinkArrows.find((c) => c.id === "middle_left")).toMatchObject({
      dx: 0,
      dy: -1,
      kind: "shrink",
    });
    expect(topLeftShrinkArrows.find((c) => c.id === "center")).toMatchObject({
      dx: -1,
      dy: -1,
      kind: "shrink",
    });
  });

  it("シナリオ 2: 余白追加 (±px) 相対モード・極端値の安全クランプ (64..8192)・正規化プレビュー領域図を正しく計算する", () => {
    const relativeExpand = computeCanvasResizePlan({
      currentWidth: 1280,
      currentHeight: 720,
      targetWidth: 1280,
      targetHeight: 720,
      anchor: "center",
      relativeMode: true,
      deltaW: 200,
      deltaH: 160,
      fillMode: "solid",
      fillHex: "#ffffff",
    });
    expect(relativeExpand.targetWidth).toBe(1480);
    expect(relativeExpand.targetHeight).toBe(880);
    expect(relativeExpand.offsetX).toBe(100);
    expect(relativeExpand.offsetY).toBe(80);
    expect(relativeExpand.fillHex).toBe("#FFFFFF");
    expect(relativeExpand.willCrop).toBe(false);

    // 範囲外入力は 64..8192 px に安全クランプされる
    const clampedTooSmall = computeCanvasResizePlan({
      currentWidth: 1280,
      currentHeight: 720,
      targetWidth: 12,
      targetHeight: -50,
      anchor: "top_left",
      fillMode: "transparent",
    });
    expect(clampedTooSmall.targetWidth).toBe(MIN_CANVAS_SIZE_PX);
    expect(clampedTooSmall.targetHeight).toBe(MIN_CANVAS_SIZE_PX);
    expect(clampedTooSmall.willCrop).toBe(true);

    const clampedTooLarge = computeCanvasResizePlan({
      currentWidth: 1280,
      currentHeight: 720,
      targetWidth: 99999,
      targetHeight: 16000,
      anchor: "bottom_right",
      fillMode: "blur_fit",
    });
    expect(clampedTooLarge.targetWidth).toBe(MAX_CANVAS_SIZE_PX);
    expect(clampedTooLarge.targetHeight).toBe(MAX_CANVAS_SIZE_PX);
    expect(clampedTooLarge.willExpand).toBe(true);

    // 正規化プレビュー矩形 (oldBox / newBox) は常に [0, 1] 範囲に収まりアンカー位置を反映する
    const reframePlan = computeCanvasResizePlan({
      currentWidth: 1920,
      currentHeight: 1080,
      targetWidth: 1080,
      targetHeight: 1920,
      anchor: "center",
      fillMode: "blur_fit",
    });
    for (const box of [reframePlan.oldBox, reframePlan.newBox]) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1.0001);
      expect(box.y + box.height).toBeLessThanOrEqual(1.0001);
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
    }
    // 中央基準なので oldBox と newBox の中心が一致する
    expect(reframePlan.oldBox.x + reframePlan.oldBox.width / 2).toBeCloseTo(
      reframePlan.newBox.x + reframePlan.newBox.width / 2,
      3,
    );
    expect(reframePlan.oldBox.y + reframePlan.oldBox.height / 2).toBeCloseTo(
      reframePlan.newBox.y + reframePlan.newBox.height / 2,
      3,
    );
  });

  it("シナリオ 3: SNS定番6プリセットと縮小トリミング警告判定が一貫して機能する", () => {
    expect(PHOTO_CANVAS_SIZE_PRESETS.map((p) => p.id)).toEqual([
      "youtube_thumb",
      "full_hd",
      "vertical_9_16",
      "instagram_4_5",
      "square_1_1",
      "x_header",
    ]);
    expect(findMatchingCanvasSizePreset(1280, 720)?.label).toBe("YouTube サムネ");
    expect(findMatchingCanvasSizePreset(1080, 1920)?.label).toBe("縦型 Shorts / Reels");
    expect(findMatchingCanvasSizePreset(1080, 1350)?.label).toBe("Instagram 4:5");
    expect(findMatchingCanvasSizePreset(1080, 1080)?.label).toBe("正方形 1:1");
    expect(findMatchingCanvasSizePreset(1500, 500)?.label).toBe("X ヘッダー");

    // 1920×1080 → 縦型 Shorts / Reels (1080×1920) は幅が縮小され高さが拡張されるため crop 警告が出る
    const shortsPlan = computeCanvasResizePlan({
      currentWidth: 1920,
      currentHeight: 1080,
      targetWidth: 1080,
      targetHeight: 1920,
      anchor: "center",
      fillMode: "blur_fit",
    });
    expect(shortsPlan.willCropWidth).toBe(true);
    expect(shortsPlan.willCropHeight).toBe(false);
    expect(shortsPlan.willCrop).toBe(true);
    expect(shortsPlan.willExpandHeight).toBe(true);
    expect(shortsPlan.offsetX).toBe(-420);
    expect(shortsPlan.offsetY).toBe(420);

    // 1280×720 → 1920×1080 の純粋拡大では crop 警告が出ない
    const fullHdPlan = computeCanvasResizePlan({
      currentWidth: 1280,
      currentHeight: 720,
      targetWidth: 1920,
      targetHeight: 1080,
      anchor: "top_left",
      fillMode: "solid",
      fillHex: "#1E293B",
    });
    expect(fullHdPlan.willCrop).toBe(false);
    expect(fullHdPlan.willExpand).toBe(true);
  });

  it("シナリオ 4: キャンバスサイズ変更を適用すると作品解像度・余白背景設定・全アンロックレイヤーのオフセットが一括反映される", async () => {
    const client = createBrowserStudioClient();
    const initial = await client.createProject({
      name: "SNS展開サムネ検証",
      canvas: { width: 1000, height: 1000, fps: 30, backgroundHex: "#141518" },
    });
    if (!client.addTextLayer || !client.addShapeLayer) {
      throw new Error("Expected browser studio client to support addTextLayer and addShapeLayer");
    }
    const withBg = await client.addLayer({
      projectId: initial.id,
      name: "ロック背景レイヤー",
      kind: "solid_fill",
    });
    const withTitle = await client.addTextLayer({
      projectId: withBg.id,
      name: "タイトル文字",
      spec: {
        text: "新着レビュー",
        fontFamily: "Noto Sans JP",
        fontSize: 72,
        colorHex: "#FFFFFF",
        align: "center",
        lineHeight: 1.2,
        outlineColorHex: null,
        outlineWidth: 0,
      },
    });
    const withShape = await client.addShapeLayer({
      projectId: withTitle.id,
      name: "帯バッジ",
      spec: {
        kind: "rectangle",
        fillHex: "#4B8DF8",
        strokeHex: null,
        strokeWidth: 0,
        cornerRadius: 8,
        widthPx: 320,
        heightPx: 80,
      },
    });
    // 1枚目の背景レイヤーをロックし、アンロックレイヤーのみオフセットされることも検証
    const lockedLayerId = withShape.layers[0].id;
    const lockedProject = await client.updateLayer({
      projectId: withShape.id,
      layerId: lockedLayerId,
      locked: true,
    });

    const projectRef = { current: lockedProject };
    const studio = buildStudioForProject(projectRef, client);

    // 既存オフセットを持つタイトルレイヤーへ右下アンカーで 1000×1000 → 1400×1200 (+400, +200) を適用
    const titleLayer = projectRef.current.layers.find((l) => l.name === "タイトル文字");
    const shapeLayer = projectRef.current.layers.find((l) => l.name === "帯バッジ");
    expect(titleLayer).toBeTruthy();
    expect(shapeLayer).toBeTruthy();
    if (!titleLayer || !shapeLayer) {
      throw new Error("Expected title and shape layers to exist");
    }
    photoProActions.setLayerTransformOverride(titleLayer.id, {
      offsetX: 30,
      offsetY: -20,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    });

    const recordedTransforms = new Map<string, LayerTransformDto>();
    const expandPlan = computeCanvasResizePlan({
      currentWidth: 1000,
      currentHeight: 1000,
      targetWidth: 1400,
      targetHeight: 1200,
      anchor: "bottom_right",
      fillMode: "solid",
      fillHex: "#1E293B",
    });
    const result = await executeApplyCanvasResize(studio, projectRef.current, expandPlan, {
      onSetLayerTransform: (layerId, transform) => {
        recordedTransforms.set(layerId, transform);
      },
    });

    expect(projectRef.current.canvas.width).toBe(1400);
    expect(projectRef.current.canvas.height).toBe(1200);
    expect(projectRef.current.canvas.backgroundHex).toBe("#1E293B");
    expect(result.shiftedLayerCount).toBe(2);
    expect(recordedTransforms.has(lockedLayerId)).toBe(false);
    expect(recordedTransforms.get(titleLayer.id)).toMatchObject({
      offsetX: 430,
      offsetY: 180,
    });
    expect(recordedTransforms.get(shapeLayer.id)).toMatchObject({
      offsetX: 400,
      offsetY: 200,
    });
    expect(resolveEffectiveLayerTransform(titleLayer, getPhotoProState())).toMatchObject({
      offsetX: 430,
      offsetY: 180,
    });
    expect(
      resolveProjectCanvasExtensionFill(getPhotoProState(), projectRef.current.id),
    ).toMatchObject({
      mode: "solid",
      fillHex: "#1E293B",
    });

    // 続けて縦型 Shorts (1080×1920) へぼかし背景埋めで変換
    const blurPlan = computeCanvasResizePlan({
      currentWidth: projectRef.current.canvas.width,
      currentHeight: projectRef.current.canvas.height,
      targetWidth: 1080,
      targetHeight: 1920,
      anchor: "center",
      fillMode: "blur_fit",
    });
    await executeApplyCanvasResize(studio, projectRef.current, blurPlan);

    expect(projectRef.current.canvas.width).toBe(1080);
    expect(projectRef.current.canvas.height).toBe(1920);
    expect(resolveProjectCanvasExtensionFill(getPhotoProState(), projectRef.current.id)?.mode).toBe(
      "blur_fit",
    );
    // 1400×1200 → 1080×1920 (中央) なので (-160, +360) 加算: タイトルは (430-160, 180+360) = (270, 540)
    expect(resolveEffectiveLayerTransform(titleLayer, getPhotoProState())).toMatchObject({
      offsetX: 270,
      offsetY: 540,
    });
  });

  it("シナリオ 5: PhotoOptionBar のキャンバスサイズ導線とモーダルUI（6プリセット・9点アンカー・SVGプレビュー・余白背景）が日本語で完全描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "YouTube サムネイル",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const projectRef = { current: project };
    const studio = buildStudioForProject(projectRef, client);

    const optionBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(optionBarHtml).toContain('data-testid="photo-canvas-size-button"');
    expect(optionBarHtml).toContain("キャンバスサイズ");

    const modalHtml = renderToStaticMarkup(
      createElement(CanvasSizeModal, {
        open: true,
        studio,
        project,
        onClose: () => {},
        initialAnchor: "top_left",
        initialFillMode: "blur_fit",
      }),
    );

    expect(modalHtml).toContain('data-testid="canvas-size-modal"');
    expect(modalHtml).toContain("キャンバスサイズ・余白変更");
    expect(modalHtml).toContain("絶対サイズ (px)");
    expect(modalHtml).toContain("余白追加 (±px)");
    expect(modalHtml).toContain("縦横比を維持");
    expect(modalHtml).toContain("縦横入替");
    expect(modalHtml).toContain('data-testid="canvas-size-preview-svg"');
    expect(modalHtml).toContain("現在 1920×1080 → 変更後 1920×1080");

    for (const preset of PHOTO_CANVAS_SIZE_PRESETS) {
      expect(modalHtml).toContain(`data-testid="canvas-size-preset-${preset.id}"`);
      expect(modalHtml).toContain(preset.label);
    }
    for (const cell of CANVAS_ANCHOR_GRID) {
      expect(modalHtml).toContain(`data-testid="canvas-anchor-${cell.id}"`);
    }
    for (const fillOption of CANVAS_FILL_MODE_OPTIONS) {
      expect(modalHtml).toContain(`data-testid="canvas-fill-${fillOption.id}"`);
      expect(modalHtml).toContain(fillOption.label);
    }
  });
});
