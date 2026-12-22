/**
 * 利用者シナリオテスト（Issue #456）:
 * 3D スタジオの照明タブから 4 種のスタジオ環境映り込みプリセット（スタジオソフトボックス・暖色サンセット・
 * ネオン夜景・自然光デイライト）と透過背景対応のソフト接地影（シャドウキャッチャー）を切り替えた際、
 * 1. 金属・ガラス質感のリアルタイム 3D 描画色（RGB / 輝度）が各プリセットに応じて明確に変化すること
 * 2. 透過背景でのソフト接地影（シャドウキャッチャー）が描画され、オン／オフ・濃さ・柔らかさが反映されること
 * 3. スナップショット保存・復元および Rust 書き出し用 `sceneJson` へすべての環境光・接地影設定が欠落なく永続化されること
 * 4. 3D スタジオ UI（SSR マークアップ）がエラーなく描画され、環境・接地影操作契約が維持されること
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { toRustScene3DDto } from "../features/audio/audio3dIpcBridge";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import {
  DEFAULT_SCENE3D_ENVIRONMENT,
  STUDIO_ENV_PRESETS,
  type StudioEnvPresetId,
  sampleStudioEnvironmentRgb,
} from "../features/scene3d/scene3dEnvironment";
import { buildScene3DRenderPlan, renderScene3DToCanvas } from "../features/scene3d/scene3dRenderer";
import {
  evaluateScene3DAtTime,
  exportScene3DStateSnapshot,
  getScene3DState,
  hydrateScene3DStateSnapshot,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

function createMinimalMockCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  radialGradientCount: () => number;
  fillRectCount: () => number;
} {
  let radialCount = 0;
  let fillRects = 0;
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "round",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    clearRect() {},
    fillRect() {
      fillRects += 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    fill() {},
    stroke() {},
    fillText() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      radialCount += 1;
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    radialGradientCount: () => radialCount,
    fillRectCount: () => fillRects,
  };
}

describe("Issue #456: DaVinci Fusion 3D スタジオ環境映り込み & 透過ソフト接地影シナリオ", () => {
  beforeEach(() => {
    scene3dActions.reset();
  });

  it("シナリオ 1: 4 種のスタジオ HDRI 環境プリセットが金属・ガラス面の映り込み色調をそれぞれ明確に変える", () => {
    const sphere = scene3dActions.addPrimitive("sphere", "クローム球");
    scene3dActions.setObjectMaterialPreset(sphere.id, "metallic_silver");

    const samplePresetRgb = (presetId: StudioEnvPresetId) => {
      scene3dActions.setStudioEnvPreset(presetId);
      scene3dActions.updateEnvironment({ environmentIntensity: 1.15, rimLightIntensity: 0.45 });
      const frame = evaluateScene3DAtTime(getScene3DState());
      const plan = buildScene3DRenderPlan({
        width: 480,
        height: 270,
        camera: frame.camera,
        lighting: frame.lighting,
        lightingRigId: frame.lightingRigId,
        environment: frame.environment,
        objects: frame.renderObjects.filter((obj) => obj.id === sphere.id),
      });
      expect(plan.stats.drawnTriangles).toBeGreaterThan(20);
      return plan.stats.averageRgb ?? { r: 0, g: 0, b: 0 };
    };

    const rgbNone = samplePresetRgb("none");
    const rgbSoftbox = samplePresetRgb("studio_softbox");
    const rgbSunset = samplePresetRgb("warm_sunset");
    const rgbCyber = samplePresetRgb("cyber_neon");
    const rgbDaylight = samplePresetRgb("natural_daylight");

    const rgbDist = (
      a: { r: number; g: number; b: number },
      b: { r: number; g: number; b: number },
    ) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);

    expect(rgbDist(rgbNone, rgbSoftbox)).toBeGreaterThan(10);
    expect(rgbDist(rgbNone, rgbSunset)).toBeGreaterThan(12);
    expect(rgbDist(rgbNone, rgbCyber)).toBeGreaterThan(12);
    expect(rgbDist(rgbNone, rgbDaylight)).toBeGreaterThan(10);

    // 暖色サンセットは青空デイライトより赤み（R - B）が強い
    expect(rgbSunset.r - rgbSunset.b).toBeGreaterThan(rgbDaylight.r - rgbDaylight.b + 12);

    // 解析的 HDRI サンプラー自体も各プリセットで固有の光学分布を返す
    const cyberLeft = sampleStudioEnvironmentRgb(
      "cyber_neon",
      { x: -0.74, y: 0.24, z: 0.63 },
      0.15,
    );
    const cyberRight = sampleStudioEnvironmentRgb(
      "cyber_neon",
      { x: 0.74, y: 0.22, z: 0.64 },
      0.15,
    );
    expect(cyberLeft[2]).toBeGreaterThan(cyberLeft[0] * 2);
    expect(cyberRight[0]).toBeGreaterThan(cyberRight[1] * 2);
  });

  it("シナリオ 2: 透過書き出しモードでもソフト接地影のみを描画し、背景塗りつぶし（不透明床）を作らない", () => {
    scene3dActions.setEnvironmentBackdrop("transparent");
    scene3dActions.setStudioEnvPreset("studio_softbox");
    scene3dActions.updateEnvironment({
      contactShadowEnabled: true,
      shadowOpacity: 0.6,
      shadowBlur: 0.5,
      floorReflection: 0,
    });

    const frame = evaluateScene3DAtTime(getScene3DState());
    const mockOn = createMinimalMockCanvasContext();
    const planOn = renderScene3DToCanvas(mockOn.ctx, {
      width: 640,
      height: 360,
      camera: frame.camera,
      lighting: frame.lighting,
      lightingRigId: frame.lightingRigId,
      environment: frame.environment,
      background: { mode: "transparent" },
      renderTarget: "export",
      showGrid: false,
      showGizmo: false,
      objects: frame.renderObjects,
    });
    expect(planOn.stats.transparentExport).toBe(true);
    expect(planOn.stats.contactShadowCount).toBeGreaterThan(0);
    expect(mockOn.fillRectCount()).toBe(0);
    expect(mockOn.radialGradientCount()).toBeGreaterThan(0);

    // 接地影をオフにすると接地影カウントが 0 になる
    scene3dActions.updateEnvironment({ contactShadowEnabled: false });
    const frameOff = evaluateScene3DAtTime(getScene3DState());
    const mockOff = createMinimalMockCanvasContext();
    const planOff = renderScene3DToCanvas(mockOff.ctx, {
      width: 640,
      height: 360,
      camera: frameOff.camera,
      lighting: frameOff.lighting,
      lightingRigId: frameOff.lightingRigId,
      environment: frameOff.environment,
      background: { mode: "transparent" },
      renderTarget: "export",
      showGrid: false,
      showGizmo: false,
      objects: frameOff.renderObjects,
    });
    expect(planOff.stats.contactShadowCount).toBe(0);
  });

  it("シナリオ 3: スタジオ環境光と接地影設定がスナップショット往復と Rust 書き出し DTO へ完全に同期される", () => {
    scene3dActions.setStudioEnvPreset("cyber_neon");
    scene3dActions.updateEnvironment({
      environmentIntensity: 1.35,
      rimLightIntensity: 0.85,
      contactShadowEnabled: true,
      shadowOpacity: 0.64,
      shadowBlur: 0.52,
    });

    const snapshot = exportScene3DStateSnapshot(getScene3DState());
    expect(snapshot.environment?.environmentPreset).toBe("cyber_neon");
    expect(snapshot.environment?.environmentIntensity).toBeCloseTo(1.35, 3);
    expect(snapshot.environment?.rimLightIntensity).toBeCloseTo(0.85, 3);
    expect(snapshot.environment?.contactShadowEnabled).toBe(true);
    expect(snapshot.environment?.shadowOpacity).toBeCloseTo(0.64, 3);
    expect(snapshot.environment?.shadowBlur).toBeCloseTo(0.52, 3);

    scene3dActions.reset();
    expect(getScene3DState().environment.environmentPreset).toBe(
      DEFAULT_SCENE3D_ENVIRONMENT.environmentPreset,
    );

    const hydrated = hydrateScene3DStateSnapshot(snapshot);
    expect(hydrated.environment.environmentPreset).toBe("cyber_neon");
    expect(hydrated.environment.environmentIntensity).toBeCloseTo(1.35, 3);
    expect(hydrated.environment.rimLightIntensity).toBeCloseTo(0.85, 3);
    expect(hydrated.environment.contactShadowEnabled).toBe(true);
    expect(hydrated.environment.shadowOpacity).toBeCloseTo(0.64, 3);
    expect(hydrated.environment.shadowBlur).toBeCloseTo(0.52, 3);

    // Rust `Scene3D` JSON 書き出し DTO にも同一値が載る（Preview == Export 一貫性）
    const rustDto = toRustScene3DDto(hydrated);
    expect(rustDto.lighting.environment_preset).toBe("cyber_neon");
    expect(rustDto.lighting.environment_intensity).toBeCloseTo(1.35, 3);
    expect(rustDto.lighting.rim_light_intensity).toBeCloseTo(0.85, 3);
    expect(rustDto.lighting.ground_shadow_enabled).toBe(true);
    expect(rustDto.lighting.ground_shadow_opacity).toBeCloseTo(0.64, 3);
    expect(rustDto.lighting.ground_shadow_softness).toBeCloseTo(0.52, 3);
  });

  it("シナリオ 4: 5 種のスタジオ環境プリセット定義と 3D スタジオパネル描画が破綻しない", () => {
    expect(STUDIO_ENV_PRESETS.map((p) => p.id)).toEqual([
      "none",
      "studio_softbox",
      "warm_sunset",
      "cyber_neon",
      "natural_daylight",
    ]);
    const markup = renderToStaticMarkup(createElement(Scene3DStudioPanel));
    expect(markup).toContain("scene3d-studio-panel");
    expect(markup).toContain("照明");
  });
});
