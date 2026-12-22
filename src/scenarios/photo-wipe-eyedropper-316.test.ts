import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyColorGradeToImageData } from "../app/canvasRenderer";
import { createBrowserStudioClient } from "../app/studioClient";
import { ZERO_COLOR_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import {
  createDefaultLevelsState,
  isLevelsStateNeutral,
  type LevelsState,
  PhotoLevelsHslPanel,
} from "../features/inspector/PhotoLevelsHslPanel";
import { PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import {
  applyToneEyedropperSample,
  getPhotoCompareEyedropperState,
  photoCompareEyedropperActions,
  undoLastToneEyedropperSample,
} from "../features/photo/photoCompareEyedropperStore";
import { photoProActions, resolveProjectLevels } from "../features/photo/photoProStore";
import {
  buildSplitBeforeClipPath,
  type Canvas2DSampleTarget,
  clampSplitPosition,
  computeBlackPointAdjustment,
  computeNeutralGrayBalance,
  computeSplitPositionFromPointer,
  computeWhitePointAdjustment,
  cycleSplitCompareMode,
  MAX_SPLIT_POSITION,
  MIN_SPLIT_POSITION,
  sampleCanvasRegionAverageRgb,
} from "../features/photo/toneBalanceEyedropper";
import type { ColorAdjustmentDto, ProjectSnapshotDto_Serialize } from "../generated/bindings";

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  return {
    project,
    selectedLayerId: project.layers[0]?.id ?? null,
    workspace: "photo",
    clientMode: "browser",
    density: "laptop",
    activeTool: "select",
    zoom: 1,
    fitMode: true,
    showRulers: false,
    compareBefore: false,
    showSafeGuides: false,
    histogram: null,
    loadedImages: new Map(),
    compactDrawer: null,
    selectLayer: () => {},
    setActiveTool: () => {},
    setZoom: () => {},
    setFitMode: () => {},
    setShowRulers: () => {},
    setCompareBefore: () => {},
    setShowSafeGuides: () => {},
    setHistogram: () => {},
    applyMasterAdjustment: async () => {},
    applyCrop: async () => {},
    setCompactDrawer: () => {},
    ...overrides,
  } as unknown as StudioStateController;
}

function createSyntheticCanvas(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number],
): Canvas2DSampleTarget {
  const full = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const [r, g, b, a] = fill(x, y);
      full[idx] = r;
      full[idx + 1] = g;
      full[idx + 2] = b;
      full[idx + 3] = a;
    }
  }
  return {
    width,
    height,
    getContext: () => ({
      getImageData: (sx: number, sy: number, sw: number, sh: number) => {
        const out = new Uint8ClampedArray(sw * sh * 4);
        for (let row = 0; row < sh; row += 1) {
          for (let col = 0; col < sw; col += 1) {
            const srcIdx = ((sy + row) * width + (sx + col)) * 4;
            const dstIdx = (row * sw + col) * 4;
            out[dstIdx] = full[srcIdx] ?? 0;
            out[dstIdx + 1] = full[srcIdx + 1] ?? 0;
            out[dstIdx + 2] = full[srcIdx + 2] ?? 0;
            out[dstIdx + 3] = full[srcIdx + 3] ?? 0;
          }
        }
        return { data: out };
      },
    }),
  };
}

function renderSinglePixelThroughGrade(
  rgb: readonly [number, number, number],
  temperature: number,
  tint: number,
): [number, number, number] {
  const data = new Uint8ClampedArray([rgb[0], rgb[1], rgb[2], 255]);
  applyColorGradeToImageData({ width: 1, height: 1, data } as ImageData, {
    ...ZERO_COLOR_ADJUSTMENT,
    temperature,
    tint,
  });
  return [data[0], data[1], data[2]];
}

describe("Issue #316: 分割比較カーテン＆黒点・中間灰・白点トーンバランススポイト", () => {
  beforeEach(() => {
    photoCompareEyedropperActions.reset();
    photoProActions.resetPhotoProState();
  });

  afterEach(() => {
    photoCompareEyedropperActions.reset();
    photoProActions.resetPhotoProState();
  });

  it("シナリオ 1: 暖色・寒色・マゼンタ・緑かぶりの中間灰サンプルがニュートラルへ収束し、黒点・白点の不変条件と分割カーテンの座標クランプおよび3x3平均サンプリングが正しく機能する", () => {
    // 1. 中間灰バランス：各種色かぶりサンプルが実レンダラー通過後に |R-B| と |G-(R+B)/2| を大幅に低減する
    const castSamples: ReadonlyArray<{
      readonly name: string;
      readonly rgb: [number, number, number];
    }> = [
      { name: "暖色かぶり", rgb: [176, 146, 118] },
      { name: "寒色かぶり", rgb: [114, 146, 178] },
      { name: "マゼンタかぶり", rgb: [160, 136, 160] },
      { name: "緑かぶり", rgb: [138, 158, 138] },
    ];

    for (const sample of castSamples) {
      const [r0, g0, b0] = sample.rgb;
      const beforeRb = Math.abs(r0 - b0);
      const beforeGm = Math.abs(g0 - (r0 + b0) / 2);

      const balanced = computeNeutralGrayBalance(sample.rgb);
      const [r1, g1, b1] = renderSinglePixelThroughGrade(
        sample.rgb,
        balanced.targetTemperature,
        balanced.targetTint,
      );
      const afterRb = Math.abs(r1 - b1);
      const afterGm = Math.abs(g1 - (r1 + b1) / 2);

      if (beforeRb > 0) {
        expect(afterRb, `${sample.name}: |R-B| should shrink`).toBeLessThan(beforeRb * 0.25);
      }
      if (beforeGm > 0) {
        expect(afterGm, `${sample.name}: |G-(R+B)/2| should shrink`).toBeLessThan(beforeGm * 0.25);
      }
      expect(balanced.rgbGain.r).toBeGreaterThanOrEqual(0.5);
      expect(balanced.rgbGain.r).toBeLessThanOrEqual(2);
      expect(balanced.summary).toContain("ホワイトバランス");
    }

    // 2. 黒点・白点クランプと inputBlack < inputWhite - 10 不変条件
    const darkSample = computeBlackPointAdjustment([36, 32, 30], 255);
    expect(darkSample.inputBlack).toBeGreaterThan(20);
    expect(darkSample.inputBlack).toBeLessThan(40);
    expect(darkSample.inputBlack).toBeLessThan(255 - 10);

    const crushedGuard = computeBlackPointAdjustment([240, 240, 240], 180);
    expect(crushedGuard.inputBlack).toBeLessThan(180 - 10);
    expect(crushedGuard.inputBlack).toBeLessThanOrEqual(200);

    const brightSample = computeWhitePointAdjustment([232, 226, 214], 0);
    expect(brightSample.inputWhite).toBeGreaterThanOrEqual(220);
    expect(brightSample.inputWhite).toBeLessThanOrEqual(240);
    expect(brightSample.inputWhite).toBeGreaterThan(0 + 10);

    const narrowWhiteGuard = computeWhitePointAdjustment([20, 20, 20], 110);
    expect(narrowWhiteGuard.inputWhite).toBeGreaterThan(110 + 10);

    // 3. 分割カーテン座標クランプ・切替・clip-path
    expect(clampSplitPosition(-0.4)).toBe(MIN_SPLIT_POSITION);
    expect(clampSplitPosition(1.8)).toBe(MAX_SPLIT_POSITION);
    expect(clampSplitPosition(Number.NaN)).toBe(0.5);
    expect(cycleSplitCompareMode("off")).toBe("vertical");
    expect(cycleSplitCompareMode("vertical")).toBe("horizontal");
    expect(cycleSplitCompareMode("horizontal")).toBe("off");

    const rect = { left: 100, top: 50, width: 400, height: 200 };
    expect(computeSplitPositionFromPointer("vertical", 200, 100, rect)).toBe(0.25);
    expect(computeSplitPositionFromPointer("vertical", 50, 100, rect)).toBe(0.05);
    expect(computeSplitPositionFromPointer("horizontal", 200, 200, rect)).toBe(0.75);
    expect(computeSplitPositionFromPointer("horizontal", 200, 500, rect)).toBe(0.95);
    expect(buildSplitBeforeClipPath("vertical", 0.5)).toBe("inset(0 50% 0 0)");
    expect(buildSplitBeforeClipPath("horizontal", 0.35)).toBe("inset(0 0 65% 0)");
    expect(buildSplitBeforeClipPath("off", 0.5)).toBe("none");

    // 4. 3x3平均サンプリングが単一ピクセルのスパイクノイズを平滑化する
    const noisyCanvas = createSyntheticCanvas(5, 5, (x, y) => {
      if (x === 2 && y === 2) return [255, 0, 0, 255]; // 1px spike noise
      return [120, 120, 120, 255];
    });
    const avgRgb = sampleCanvasRegionAverageRgb(noisyCanvas, 2, 2, 1);
    expect(avgRgb).toEqual([135, 107, 107]);
    expect(sampleCanvasRegionAverageRgb(null, 2, 2, 1)).toBeNull();
  });

  it("シナリオ 2: 比較カーテンを左右分割・上下分割へ切り替えると PhotoOptionBar と PhotoViewport に原本・調整後バッジと正確な clip-path 付きドラッグ境界が表示される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_Split_Curtain_316",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "ポートレート",
      kind: "image",
      sourcePath: "/samples/portrait.jpg",
    });
    const studio = buildMockStudioController(project);

    // オフ時：比較カーテンボタンが存在し、分割オーバーレイは非表示
    const offBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(offBarHtml).toContain('data-testid="photo-split-compare-toggle"');
    expect(offBarHtml).toContain("比較カーテン");
    expect(offBarHtml).toContain("前後比較");
    expect(offBarHtml).toContain("whitespace-nowrap");

    const offViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(offViewportHtml).not.toContain('data-testid="photo-split-curtain-overlay"');

    // 左右分割（50%）
    photoCompareEyedropperActions.cycleSplitMode();
    expect(getPhotoCompareEyedropperState().splitMode).toBe("vertical");
    const verticalBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(verticalBarHtml).toContain("左右分割");

    const verticalViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(verticalViewportHtml).toContain('data-testid="photo-split-curtain-overlay"');
    expect(verticalViewportHtml).toContain('data-split-mode="vertical"');
    expect(verticalViewportHtml).toContain("原本");
    expect(verticalViewportHtml).toContain("調整後");
    expect(verticalViewportHtml).toContain('data-testid="photo-split-divider"');
    expect(verticalViewportHtml).toContain("clip-path:inset(0 50% 0 0)");

    // 上下分割（35%）
    photoCompareEyedropperActions.cycleSplitMode();
    photoCompareEyedropperActions.setSplitPosition(0.35);
    expect(getPhotoCompareEyedropperState().splitMode).toBe("horizontal");

    const horizontalBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(horizontalBarHtml).toContain("上下分割");

    const horizontalViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(horizontalViewportHtml).toContain('data-split-mode="horizontal"');
    expect(horizontalViewportHtml).toContain('aria-orientation="vertical"');
    expect(horizontalViewportHtml).toContain("clip-path:inset(0 0 65% 0)");
    expect(horizontalViewportHtml).toContain("top:35%");
  });

  it("シナリオ 3: 黒点・中間灰・白点スポイトを待機してピクセルを拾うと非破壊でレベル補正・色温度/ティントへ反映され、トースト表示・自動解除・元に戻す／初期化で復元できる", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_Tone_Eyedropper_316",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "スタジオ撮影",
      kind: "image",
      sourcePath: "/samples/studio.jpg",
    });

    let currentAdjustment: ColorAdjustmentDto = { ...ZERO_COLOR_ADJUSTMENT };
    const studio = buildMockStudioController(project, {
      applyMasterAdjustment: async (next: ColorAdjustmentDto) => {
        currentAdjustment = { ...next };
      },
    });

    // インスペクタ（基本色・レベル補正の両方）に3スポイトボタンが表示される
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "grade" }),
    );
    expect(inspectorHtml).toContain('data-testid="tone-eyedropper-black"');
    expect(inspectorHtml).toContain('data-testid="tone-eyedropper-gray"');
    expect(inspectorHtml).toContain('data-testid="tone-eyedropper-white"');
    expect(inspectorHtml).toContain("黒点スポイト");
    expect(inspectorHtml).toContain("中間灰スポイト");
    expect(inspectorHtml).toContain("白点スポイト");

    const levelsHtml = renderToStaticMarkup(
      createElement(PhotoLevelsHslPanel, {
        levels: createDefaultLevelsState(),
        histogram: null,
      }),
    );
    expect(levelsHtml).toContain('data-testid="levels-eyedropper-black"');
    expect(levelsHtml).toContain('data-testid="levels-eyedropper-gray"');
    expect(levelsHtml).toContain('data-testid="levels-eyedropper-white"');

    // 中間灰スポイトを待機状態にするとアクティブ表示＆HUD が出る
    photoCompareEyedropperActions.armEyedropper("gray");
    expect(getPhotoCompareEyedropperState().activeEyedropper).toBe("gray");
    const armedInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "grade" }),
    );
    expect(armedInspectorHtml).toContain('data-armed="true"');
    const armedViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(armedViewportHtml).toContain('data-testid="tone-eyedropper-armed-hud"');

    // 1. 中間灰スポイトで暖色かぶりサンプルを適用 → 色温度が寒色方向へ補正され自動解除＋トースト表示
    const grayOutcome = applyToneEyedropperSample({
      mode: "gray",
      rgb: [180, 148, 120],
      projectId: project.id,
      currentLevels: resolveProjectLevels(
        {
          levels: createDefaultLevelsState(),
          levelsByProject: {},
        } as Parameters<typeof resolveProjectLevels>[0],
        project.id,
      ),
      currentAdjustment,
      setLevels: (next: LevelsState, pid?: string | null) => photoProActions.setLevels(next, pid),
      applyMasterAdjustment: (next) => studio.applyMasterAdjustment(next),
    });
    expect(grayOutcome.nextAdjustment?.temperature).toBeLessThan(-0.5);
    expect(currentAdjustment.temperature).toBeLessThan(-0.5);
    expect(getPhotoCompareEyedropperState().activeEyedropper).toBeNull();
    expect(getPhotoCompareEyedropperState().statusToast).toBe(
      "中間灰を基準にホワイトバランスを補正しました",
    );

    const toastViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(toastViewportHtml).toContain('data-testid="tone-eyedropper-toast"');
    expect(toastViewportHtml).toContain("中間灰を基準にホワイトバランスを補正しました");

    // 元に戻すで色温度・ティントが 0 に復元される
    const undoneGray = undoLastToneEyedropperSample({
      setLevels: (next, pid) => photoProActions.setLevels(next, pid),
      applyMasterAdjustment: (next) => studio.applyMasterAdjustment(next),
    });
    expect(undoneGray).toBe(true);
    expect(currentAdjustment.temperature).toBe(0);
    expect(currentAdjustment.tint).toBe(0);

    // 2. 黒点・白点スポイト適用 → Levels が非破壊更新され、リセットで完全復元される
    let trackedLevels = createDefaultLevelsState();
    applyToneEyedropperSample({
      mode: "black",
      rgb: [34, 30, 28],
      projectId: project.id,
      currentLevels: trackedLevels,
      currentAdjustment,
      setLevels: (next, pid) => {
        trackedLevels = next;
        photoProActions.setLevels(next, pid);
      },
      applyMasterAdjustment: (next) => studio.applyMasterAdjustment(next),
    });
    expect(trackedLevels.rgb.inputBlack).toBeGreaterThan(20);
    expect(isLevelsStateNeutral(trackedLevels)).toBe(false);

    applyToneEyedropperSample({
      mode: "white",
      rgb: [228, 224, 218],
      projectId: project.id,
      currentLevels: trackedLevels,
      currentAdjustment,
      setLevels: (next, pid) => {
        trackedLevels = next;
        photoProActions.setLevels(next, pid);
      },
      applyMasterAdjustment: (next) => studio.applyMasterAdjustment(next),
    });
    expect(trackedLevels.rgb.inputWhite).toBeLessThan(240);
    expect(trackedLevels.rgb.inputBlack).toBeLessThan(trackedLevels.rgb.inputWhite - 10);

    // リセットでニュートラル状態へ戻る
    photoProActions.resetLevelsAndHsl(project.id);
    const afterResetLevels = resolveProjectLevels(
      {
        levels: createDefaultLevelsState(),
        levelsByProject: {},
      } as Parameters<typeof resolveProjectLevels>[0],
      project.id,
    );
    expect(isLevelsStateNeutral(afterResetLevels)).toBe(true);
  });
});
