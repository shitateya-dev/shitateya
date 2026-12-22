import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import {
  DEFAULT_SCENE3D_ENVIRONMENT,
  DEFAULT_TEXT3D_EXTRUSION_STYLE,
  render3DTextExtrusion,
  SCENE3D_ENVIRONMENT_BACKDROPS,
  type Scene3DBackdropPresetId,
} from "../features/scene3d/scene3dEnvironment";
import { DEFAULT_CAMERA_3D } from "../features/scene3d/scene3dMath";
import { buildScene3DRenderPlan, renderScene3DToCanvas } from "../features/scene3d/scene3dRenderer";
import {
  evaluateScene3DAtTime,
  exportScene3DStateSnapshot,
  getScene3DState,
  hydrateScene3DStateSnapshot,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

interface RecordedCanvasMetrics {
  ctx: CanvasRenderingContext2D;
  clearRectCalls: number;
  fillRectCalls: number;
  fillCalls: number;
  strokeCalls: number;
  gradientStops: string[];
  fillStyles: string[];
  maxShadowBlur: number;
}

function createRichMockCanvasContext(): RecordedCanvasMetrics {
  const gradientStops: string[] = [];
  const fillStyles: string[] = [];
  let clearRectCalls = 0;
  let fillRectCalls = 0;
  let fillCalls = 0;
  let strokeCalls = 0;
  let maxShadowBlur = 0;
  let currentFillStyle: unknown = "";
  let currentShadowBlur = 0;

  const makeGradient = () => ({
    addColorStop: vi.fn((_offset: number, color: string) => {
      gradientStops.push(color);
    }),
  });

  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    clearRect: vi.fn(() => {
      clearRectCalls += 1;
    }),
    fillRect: vi.fn(() => {
      fillRectCalls += 1;
    }),
    createLinearGradient: vi.fn(() => makeGradient()),
    createRadialGradient: vi.fn(() => makeGradient()),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => {
      fillCalls += 1;
      if (typeof currentFillStyle === "string") {
        fillStyles.push(currentFillStyle);
      }
    }),
    stroke: vi.fn(() => {
      strokeCalls += 1;
    }),
    fillText: vi.fn(),
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(val: unknown) {
      currentFillStyle = val;
    },
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "round",
    font: "",
    textAlign: "center",
    textBaseline: "middle",
    shadowColor: "",
    get shadowBlur() {
      return currentShadowBlur;
    },
    set shadowBlur(val: number) {
      currentShadowBlur = val;
      if (val > maxShadowBlur) {
        maxShadowBlur = val;
      }
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    get clearRectCalls() {
      return clearRectCalls;
    },
    get fillRectCalls() {
      return fillRectCalls;
    },
    get fillCalls() {
      return fillCalls;
    },
    get strokeCalls() {
      return strokeCalls;
    },
    gradientStops,
    fillStyles,
    get maxShadowBlur() {
      return maxShadowBlur;
    },
  };
}

describe("Issue #299 利用者シナリオ: 3Dスタジオ環境背景プリセット・接地影/床映り込み・3D文字立体厚み", () => {
  beforeEach(() => {
    scene3dActions.reset();
  });

  afterEach(() => {
    scene3dActions.reset();
  });

  it("シナリオ 1: 6 種の環境背景プリセット切替が即座に描画表現へ反映され、透過合成用ではプレビューがチェック柄・書き出し/送出時が完全透過(alpha=0)になる", () => {
    expect(SCENE3D_ENVIRONMENT_BACKDROPS).toHaveLength(6);
    const expectedIds: Scene3DBackdropPresetId[] = [
      "studio_dark",
      "cyclorama_white",
      "cyber_neon",
      "sunset_sky",
      "product_stage",
      "transparent",
    ];
    expect(SCENE3D_ENVIRONMENT_BACKDROPS.map((p) => p.id)).toEqual(expectedIds);

    const stopFingerprints = new Map<Scene3DBackdropPresetId, string>();

    for (const preset of SCENE3D_ENVIRONMENT_BACKDROPS) {
      scene3dActions.setEnvironmentBackdrop(preset.id);
      const st = getScene3DState();
      expect(st.environment.backdropId).toBe(preset.id);
      expect(st.statusMessage).toContain(preset.label);

      const frame = evaluateScene3DAtTime(st);
      const mock = createRichMockCanvasContext();
      const plan = renderScene3DToCanvas(mock.ctx, {
        width: 640,
        height: 360,
        camera: frame.camera,
        lighting: frame.lighting,
        lightingRigId: frame.lightingRigId,
        objects: frame.renderObjects,
        environment: frame.environment,
        renderTarget: "viewport",
        showGrid: true,
        showGizmo: true,
      });

      expect(mock.clearRectCalls).toBe(1);
      expect(mock.fillRectCalls).toBeGreaterThan(0);
      expect(plan.stats.drawnTriangles).toBeGreaterThan(20);
      stopFingerprints.set(preset.id, mock.gradientStops.join("|"));

      if (preset.id === "cyclorama_white") {
        // 白ホリゾントでは明るい背景色と白地向けの視認性が高い床グリッドが選ばれる
        expect(mock.gradientStops.some((c) => c === "#ffffff" || c === "#eef1f7")).toBe(true);
        expect(plan.gridSegments.some((s) => s.strokeStyle.includes("84, 96, 118"))).toBe(true);
      }

      if (preset.id === "cyber_neon") {
        // サイバーネオンではシアン＆マゼンタの地平線リム発光が描かれる
        expect(mock.gradientStops.some((c) => c.includes("0, 232, 255"))).toBe(true);
        expect(mock.gradientStops.some((c) => c.includes("255, 42, 206"))).toBe(true);
      }

      if (preset.id === "sunset_sky") {
        // 夕暮れスカイでは暖色琥珀色のグラデーションが描かれる
        expect(mock.gradientStops.some((c) => c === "#f08c42")).toBe(true);
      }

      if (preset.id === "product_stage") {
        // プロダクト展示台では円形ターンテーブル台座の天板・側面が描かれる
        expect(mock.fillStyles.some((s) => s.includes("14, 18, 26"))).toBe(true);
      }
    }

    // 視覚プリセット同士の背景グラデーション表現が明確に異なる
    expect(stopFingerprints.get("studio_dark")).not.toBe(stopFingerprints.get("cyclorama_white"));
    expect(stopFingerprints.get("cyber_neon")).not.toBe(stopFingerprints.get("sunset_sky"));
    expect(stopFingerprints.get("studio_dark")).not.toBe(stopFingerprints.get("product_stage"));

    // 透過合成用プリセット：ライブプレビューではチェック柄を描画し、PNG 書き出し／送出では完全透過(fillRect 0回)を保持する
    scene3dActions.setEnvironmentBackdrop("transparent");
    const transparentFrame = evaluateScene3DAtTime(getScene3DState());

    const viewportMock = createRichMockCanvasContext();
    const viewportPlan = renderScene3DToCanvas(viewportMock.ctx, {
      width: 640,
      height: 360,
      camera: transparentFrame.camera,
      lighting: transparentFrame.lighting,
      lightingRigId: transparentFrame.lightingRigId,
      objects: transparentFrame.renderObjects,
      environment: transparentFrame.environment,
      renderTarget: "viewport",
      showGrid: true,
      showGizmo: true,
    });
    expect(viewportMock.fillRectCalls).toBeGreaterThan(10); // チェック柄タイルを描画
    expect(viewportPlan.stats.transparentExport).toBe(false);

    const exportMock = createRichMockCanvasContext();
    const exportPlan = renderScene3DToCanvas(exportMock.ctx, {
      width: 640,
      height: 360,
      camera: transparentFrame.camera,
      lighting: transparentFrame.lighting,
      lightingRigId: transparentFrame.lightingRigId,
      objects: transparentFrame.renderObjects,
      environment: transparentFrame.environment,
      renderTarget: "export",
      showGrid: false,
      showGizmo: false,
    });
    expect(exportMock.clearRectCalls).toBe(1);
    expect(exportMock.fillRectCalls).toBe(0); // 背景を一切塗らず alpha=0 を厳密保持
    expect(exportPlan.stats.transparentExport).toBe(true);
    expect(exportPlan.stats.drawnTriangles).toBeGreaterThan(20);
  });

  it("シナリオ 2: 床の接地影と床映り込みの有効化・濃さ・広がり調整が描画結果とクランプ制約へ正確に反映される", () => {
    // 初期状態では接地影・床映り込みがともに有効
    const initial = getScene3DState();
    expect(initial.environment.contactShadowEnabled).toBe(true);
    expect(initial.environment.shadowOpacity).toBeCloseTo(
      DEFAULT_SCENE3D_ENVIRONMENT.shadowOpacity,
      2,
    );
    expect(initial.environment.floorReflection).toBeCloseTo(
      DEFAULT_SCENE3D_ENVIRONMENT.floorReflection,
      2,
    );

    // 1. 接地影 ON + 床映り込み ON
    scene3dActions.updateEnvironment({
      contactShadowEnabled: true,
      shadowOpacity: 0.72,
      shadowBlur: 0.65,
      floorReflection: 0.55,
    });
    const enabledFrame = evaluateScene3DAtTime(getScene3DState());
    const enabledMock = createRichMockCanvasContext();
    const enabledPlan = renderScene3DToCanvas(enabledMock.ctx, {
      width: 800,
      height: 450,
      camera: enabledFrame.camera,
      lighting: enabledFrame.lighting,
      lightingRigId: enabledFrame.lightingRigId,
      objects: enabledFrame.renderObjects,
      environment: enabledFrame.environment,
      renderTarget: "viewport",
    });

    // 既定の 2 オブジェクト（ステージ立方体 + 3Dタイトル）双方の接地影と映り込みが描画される
    expect(enabledPlan.stats.contactShadowCount).toBe(2);
    expect(enabledPlan.stats.reflectionTriangleCount).toBeGreaterThan(20);

    // 2. 接地影 OFF + 床映り込み 0
    scene3dActions.updateEnvironment({
      contactShadowEnabled: false,
      floorReflection: 0,
    });
    const disabledFrame = evaluateScene3DAtTime(getScene3DState());
    const disabledMock = createRichMockCanvasContext();
    const disabledPlan = renderScene3DToCanvas(disabledMock.ctx, {
      width: 800,
      height: 450,
      camera: disabledFrame.camera,
      lighting: disabledFrame.lighting,
      lightingRigId: disabledFrame.lightingRigId,
      objects: disabledFrame.renderObjects,
      environment: disabledFrame.environment,
      renderTarget: "viewport",
    });

    expect(disabledPlan.stats.contactShadowCount).toBe(0);
    expect(disabledPlan.stats.reflectionTriangleCount).toBe(0);
    expect(enabledMock.fillCalls).toBeGreaterThan(disabledMock.fillCalls);

    // 3. 範囲外入力は安全な領域（shadowOpacity 0..1 / floorReflection 0..0.85）へクランプされる
    scene3dActions.updateEnvironment({
      shadowOpacity: 2.5,
      shadowBlur: -0.4,
      floorReflection: 1.5,
    });
    const clamped = getScene3DState().environment;
    expect(clamped.shadowOpacity).toBe(1);
    expect(clamped.shadowBlur).toBe(0);
    expect(clamped.floorReflection).toBe(0.85);
  });

  it("シナリオ 3: 3D文字の押し出し層数・側面陰影・輪郭光彩がプレビューと書き出し双方へ反映され、旧保存シーンも安全に復元できる", () => {
    const titleObj = getScene3DState().objects.find((o) => o.kind === "text3d");
    expect(titleObj).toBeDefined();
    if (!titleObj) return;

    // 1. 押し出し層数 0 vs 16 の比較
    scene3dActions.updateText3DExtrusion(titleObj.id, {
      extrudeDepth: 0,
      sideShade: 0.1,
      rimGlow: 0,
    });
    const flatFrame = evaluateScene3DAtTime(getScene3DState());
    const flatMock = createRichMockCanvasContext();
    const flatPlan = renderScene3DToCanvas(flatMock.ctx, {
      width: 800,
      height: 450,
      camera: flatFrame.camera,
      lighting: flatFrame.lighting,
      lightingRigId: flatFrame.lightingRigId,
      objects: flatFrame.renderObjects,
      environment: flatFrame.environment,
    });
    expect(flatPlan.stats.extrusionLayerPasses).toBe(0);
    expect(flatMock.maxShadowBlur).toBe(0);

    scene3dActions.updateText3DExtrusion(titleObj.id, {
      extrudeDepth: 16,
      sideShade: 0.9,
      rimGlow: 0.8,
    });
    const deepFrame = evaluateScene3DAtTime(getScene3DState());
    const deepMock = createRichMockCanvasContext();
    const deepPlan = renderScene3DToCanvas(deepMock.ctx, {
      width: 800,
      height: 450,
      camera: deepFrame.camera,
      lighting: deepFrame.lighting,
      lightingRigId: deepFrame.lightingRigId,
      objects: deepFrame.renderObjects,
      environment: deepFrame.environment,
    });

    expect(deepPlan.stats.extrusionLayerPasses).toBe(16);
    expect(deepMock.fillCalls).toBeGreaterThan(flatMock.fillCalls + 100);
    expect(deepMock.maxShadowBlur).toBeGreaterThan(5);

    // 側面陰影の差（sideShade 0.05 vs 0.95）で平均輝度が明確に変化する
    scene3dActions.updateText3DExtrusion(titleObj.id, { sideShade: 0.05 });
    const brightSidePlan = buildScene3DRenderPlan({
      width: 800,
      height: 450,
      camera: DEFAULT_CAMERA_3D,
      lighting: getScene3DState().lighting,
      objects: evaluateScene3DAtTime(getScene3DState()).renderObjects,
    });
    scene3dActions.updateText3DExtrusion(titleObj.id, { sideShade: 0.95 });
    const darkSidePlan = buildScene3DRenderPlan({
      width: 800,
      height: 450,
      camera: DEFAULT_CAMERA_3D,
      lighting: getScene3DState().lighting,
      objects: evaluateScene3DAtTime(getScene3DState()).renderObjects,
    });
    expect(darkSidePlan.stats.averageLuminance).toBeLessThan(brightSidePlan.stats.averageLuminance);

    // 純粋ヘルパー render3DTextExtrusion の直接呼び出し検証
    const extMock = createRichMockCanvasContext();
    const extResult = render3DTextExtrusion(extMock.ctx, {
      triangles: [
        {
          points: [
            [100, 100],
            [140, 100],
            [120, 140],
          ],
          depth: 5,
          opacity: 1,
          shadedRgb: { r: 220, g: 200, b: 140 },
          isFrontCap: true,
        },
      ],
      extrudeDepth: 10,
      sideShade: 0.7,
      rimGlow: 0.6,
      stepScreenX: 1,
      stepScreenY: 0.8,
      rimColorHex: "#f2c15a",
    });
    expect(extResult.layerPasses).toBe(10);
    expect(extResult.trianglesDrawn).toBe(10);
    expect(extResult.rimGlowDrawn).toBe(true);

    // 2. 新規 3D 文字の既定値設定が addText3D へ引き継がれる
    scene3dActions.updateDefaultText3DExtrusion({
      extrudeDepth: 18,
      sideShade: 0.74,
      rimGlow: 0.5,
    });
    const newText = scene3dActions.addText3D("仕立て屋");
    expect(newText.extrudeDepth).toBe(18);
    expect(newText.sideShade).toBeCloseTo(0.74, 2);
    expect(newText.rimGlow).toBeCloseTo(0.5, 2);

    // 3. スナップショット永続化往復＋旧バージョン（environment / 押し出し属性欠落）の安全復元
    scene3dActions.setEnvironmentBackdrop("cyber_neon");
    scene3dActions.updateEnvironment({ floorReflection: 0.62, shadowOpacity: 0.8 });
    const snapshot = exportScene3DStateSnapshot(getScene3DState());
    scene3dActions.reset();
    scene3dActions.loadScene3DSnapshot(snapshot);
    const restored = getScene3DState();
    expect(restored.environment.backdropId).toBe("cyber_neon");
    expect(restored.environment.floorReflection).toBeCloseTo(0.62, 2);
    expect(restored.environment.shadowOpacity).toBeCloseTo(0.8, 2);
    const restoredNewText = restored.objects.find((o) => o.id === newText.id);
    expect(restoredNewText?.extrudeDepth).toBe(18);

    const legacyHydrated = hydrateScene3DStateSnapshot({
      camera: DEFAULT_CAMERA_3D,
      objects: [
        {
          ...titleObj,
          extrudeDepth: undefined,
          sideShade: undefined,
          rimGlow: undefined,
        },
      ],
    });
    expect(legacyHydrated.environment.backdropId).toBe("studio_dark");
    expect(legacyHydrated.environment.contactShadowEnabled).toBe(true);
    expect(legacyHydrated.objects[0]?.extrudeDepth).toBe(
      DEFAULT_TEXT3D_EXTRUSION_STYLE.extrudeDepth,
    );
  });

  it("シナリオ 4: 右側インスペクタの役割別タブ（照明タブの環境背景・接地影とオブジェクトタブの立体厚み）と 6 種プリセット・上部 1 行ツールバーが日本語表記で整合する", () => {
    const objectHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        initialInspectorTab: "object",
        onCaptureCompositeFrame: () => {},
        onSendToTimeline: () => {},
      }),
    );
    const lightingHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        initialInspectorTab: "lighting",
        onCaptureCompositeFrame: () => {},
        onSendToTimeline: () => {},
      }),
    );

    // 1. 照明タブ内の環境背景は既定折りたたみ <details>（「open」属性なしでコンパクトさを維持）
    const detailsMatch = lightingHtml.match(
      /<details[^>]*data-testid="scene3d-environment-details"[^>]*>/,
    );
    expect(detailsMatch).not.toBeNull();
    expect(detailsMatch?.[0]).not.toContain("open");
    expect(lightingHtml).toContain("環境背景");

    // 2. 6 種の環境背景プリセット（自然な日本語ラベル＋色スウォッチ＋折り返し防止）
    expect(lightingHtml).toContain('data-testid="scene3d-backdrop-presets"');
    for (const preset of SCENE3D_ENVIRONMENT_BACKDROPS) {
      expect(lightingHtml).toContain(`data-scene3d-backdrop-preset="${preset.id}"`);
      expect(lightingHtml).toContain(preset.label);
    }

    // 3. 照明タブの接地影・床映り込み、オブジェクトタブの 3D 文字立体厚み・変形・質感の各操作 UI が揃い、不要な英語専門語が混入しない
    expect(lightingHtml).toContain('data-testid="scene3d-contact-shadow-toggle"');
    expect(lightingHtml).toContain('data-testid="scene3d-shadow-opacity-slider"');
    expect(lightingHtml).toContain('data-testid="scene3d-shadow-blur-slider"');
    expect(lightingHtml).toContain('data-testid="scene3d-floor-reflection-slider"');
    expect(lightingHtml).toContain("影の濃さ");
    expect(lightingHtml).toContain("影の広がり");
    expect(lightingHtml).toContain("床の映り込み");

    expect(objectHtml).toContain('data-testid="scene3d-text-extrude-depth-slider"');
    expect(objectHtml).toContain('data-testid="scene3d-text-side-shade-slider"');
    expect(objectHtml).toContain('data-testid="scene3d-text-rim-glow-slider"');
    expect(objectHtml).toContain("押し出し厚み");
    expect(objectHtml).toContain("側面の陰影");
    expect(objectHtml).toContain("輪郭の光彩");
    expect(objectHtml).toContain("位置");
    expect(objectHtml).toContain("回転");
    expect(objectHtml).toContain("拡大縮小");
    expect(objectHtml).toContain("粗さ");
    expect(objectHtml).toContain("金属感");
    expect(objectHtml).toContain("不透明度");
    for (const tabHtml of [objectHtml, lightingHtml]) {
      const visibleText = tabHtml.replace(/<[^>]+>/g, " ");
      expect(tabHtml).not.toMatch(/Rust|FFmpeg/i);
      expect(visibleText).not.toMatch(
        /Contact Shadow|Backdrop|Extrude Depth|Rim Glow|Z Depth|Position|Rotation|Scale|Roughness|Metallic|Opacity|Fusion 3D/i,
      );
    }

    // 4. (Issue #319) 全 6 種の環境背景切替が上部バーの背景プルダウンと双方向同期する
    for (const preset of SCENE3D_ENVIRONMENT_BACKDROPS) {
      scene3dActions.setEnvironmentBackdrop(preset.id);
      const syncedHtml = renderToStaticMarkup(
        createElement(Scene3DStudioPanel, {
          onCaptureCompositeFrame: () => {},
          onSendToTimeline: () => {},
        }),
      );
      expect(syncedHtml).toContain('data-testid="scene3d-topbar-backdrop-select"');
      expect(syncedHtml).toContain(`value="${preset.id}" selected=""`);
      expect(syncedHtml).toContain(`背景: ${preset.label}`);
    }

    // 5. 上部ツールバーは厳密に 1 行構成（flex-nowrap）を維持
    const headerMatch = objectHtml.match(/<header[^>]*data-testid="scene3d-top-toolbar"[^>]*>/);
    expect(headerMatch).not.toBeNull();
    expect(headerMatch?.[0]).toContain("flex-nowrap");
    expect(headerMatch?.[0]).not.toContain("flex-wrap");
  });
});
