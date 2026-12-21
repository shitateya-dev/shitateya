import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import {
  createSphereMesh,
  DEFAULT_CAMERA_3D,
  DEFAULT_LIGHTING_RIG_3D,
  DEFAULT_MATERIAL_3D,
} from "../features/scene3d/scene3dMath";
import {
  CAMERA_MOTION_PRESETS,
  createDefaultCameraMotionConfig,
  evaluateCameraMotionAtTime,
  MATERIAL_PRESETS_3D,
  STUDIO_LIGHTING_RIGS,
} from "../features/scene3d/scene3dMotionLighting";
import { buildScene3DRenderPlan, renderScene3DToCanvas } from "../features/scene3d/scene3dRenderer";
import {
  evaluateScene3DAtTime,
  exportScene3DStateSnapshot,
  getScene3DState,
  hydrateScene3DStateSnapshot,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

function createMockCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  recordedFillStyles: string[];
} {
  const recordedFillStyles: string[] = [];
  let currentFillStyle = "";
  const ctx = {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => {
      recordedFillStyles.push(currentFillStyle);
    }),
    stroke: vi.fn(),
    fillText: vi.fn(),
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(val: string) {
      currentFillStyle = val;
    },
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "round",
    font: "",
    textAlign: "center",
    textBaseline: "middle",
  } as unknown as CanvasRenderingContext2D;

  return { ctx, recordedFillStyles };
}

describe("Issue #227 利用者シナリオ: 3D スタジオ照明リグ・質感プリセット・カメラ軌道アニメーション＆再生スクラブ", () => {
  beforeEach(() => {
    scene3dActions.reset();
  });

  afterEach(() => {
    scene3dActions.reset();
  });

  it("シナリオ 1: スタジオ照明リグ（3点照明・ネオン・暗室リム等）とオブジェクト質感（マット・金属金・ネオン発光・ガラス）の切替が描画色と輝度を明確に変化させる", () => {
    expect(STUDIO_LIGHTING_RIGS).toHaveLength(5);
    expect(MATERIAL_PRESETS_3D).toHaveLength(6);

    const sphereMesh = createSphereMesh(1.15, 16, 12);
    const neutralObject = {
      id: "hero-sphere",
      name: "ヒーロー球体",
      visible: true,
      selected: false,
      mesh: sphereMesh,
      transform: {
        position: { x: 0, y: 0.7, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      material: {
        ...DEFAULT_MATERIAL_3D,
        baseColorHex: "#c8d0dc",
        metallic: 0.1,
        roughness: 0.5,
      },
    };

    // 1. 照明リグの切替比較（three_point vs neon_cyber vs noir_rim vs golden_sunset vs high_key_white）
    const threePointPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "three_point",
      objects: [neutralObject],
    });
    const neonCyberPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "neon_cyber",
      objects: [neutralObject],
    });
    const noirRimPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "noir_rim",
      objects: [neutralObject],
    });
    const sunsetPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "golden_sunset",
      objects: [neutralObject],
    });
    const highKeyPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "high_key_white",
      objects: [neutralObject],
    });

    expect(threePointPlan.stats.drawnTriangles).toBeGreaterThan(20);
    // 暗室リムは3点照明・ハイキーより明確に暗く深い陰影になる
    expect(noirRimPlan.stats.averageLuminance).toBeLessThan(
      threePointPlan.stats.averageLuminance - 0.15,
    );
    expect(highKeyPlan.stats.averageLuminance).toBeGreaterThan(
      threePointPlan.stats.averageLuminance + 0.08,
    );
    // ネオン・サイバーは寒色シアン/マゼンタ寄りになり 3点照明と RGB 色味が明確に異なる
    const tpRgb = threePointPlan.stats.averageRgb ?? { r: 0, g: 0, b: 0 };
    const neonRgb = neonCyberPlan.stats.averageRgb ?? { r: 0, g: 0, b: 0 };
    const sunsetRgb = sunsetPlan.stats.averageRgb ?? { r: 0, g: 0, b: 0 };
    expect(neonRgb.b - neonRgb.r).toBeGreaterThan(tpRgb.b - tpRgb.r + 25);
    expect(sunsetRgb.r - sunsetRgb.b).toBeGreaterThan(tpRgb.r - tpRgb.b + 25);

    // 2. オブジェクト質感プリセットの切替比較（matte vs metallic_gold vs neon_emissive vs glass_clear）
    const mattePlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "noir_rim",
      objects: [{ ...neutralObject, materialPreset: "matte" }],
    });
    const goldPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "three_point",
      objects: [{ ...neutralObject, materialPreset: "metallic_gold" }],
    });
    const matteThreePointPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "three_point",
      objects: [{ ...neutralObject, materialPreset: "matte" }],
    });
    const neonEmissivePlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "noir_rim",
      objects: [{ ...neutralObject, materialPreset: "neon_emissive" }],
    });
    const glassPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: DEFAULT_CAMERA_3D,
      lighting: DEFAULT_LIGHTING_RIG_3D,
      lightingRigId: "three_point",
      objects: [{ ...neutralObject, materialPreset: "glass_clear" }],
    });

    // 金属・金はマットより明確に暖色（R >> B）なゴールド反射になる
    const goldRgb = goldPlan.stats.averageRgb ?? { r: 0, g: 0, b: 0 };
    const matteRgb = matteThreePointPlan.stats.averageRgb ?? { r: 0, g: 0, b: 0 };
    expect(goldRgb.r - goldRgb.b).toBeGreaterThan(matteRgb.r - matteRgb.b + 40);

    // ネオン発光は暗室リム下でも自己発光によりマットより大幅に明るくなる
    expect(neonEmissivePlan.stats.averageLuminance).toBeGreaterThan(
      mattePlan.stats.averageLuminance + 0.35,
    );

    // ガラス風クリアは半透明アルファ付き fillStyle になる
    expect(glassPlan.triangles.length).toBeGreaterThan(0);
    expect(glassPlan.triangles[0].opacity).toBeLessThan(0.6);
    expect(glassPlan.triangles[0].fillStyle).toContain("rgba(");

    // 3. ストア経由で照明リグ・質感を切り替えて Canvas 2D 実描画の fillStyle が変化することを確認
    const selectedId = getScene3DState().selectedObjectId;
    expect(selectedId).toBeTruthy();
    if (!selectedId) return;

    scene3dActions.setLightingRig("three_point");
    scene3dActions.setObjectMaterialPreset(selectedId, "matte");
    const frameA = evaluateScene3DAtTime(getScene3DState());
    const canvasA = createMockCanvasContext();
    renderScene3DToCanvas(canvasA.ctx, {
      width: 640,
      height: 360,
      camera: frameA.camera,
      lighting: frameA.lighting,
      lightingRigId: frameA.lightingRigId,
      objects: frameA.renderObjects,
    });

    scene3dActions.setLightingRig("neon_cyber");
    scene3dActions.setObjectMaterialPreset(selectedId, "neon_emissive");
    const frameB = evaluateScene3DAtTime(getScene3DState());
    const canvasB = createMockCanvasContext();
    renderScene3DToCanvas(canvasB.ctx, {
      width: 640,
      height: 360,
      camera: frameB.camera,
      lighting: frameB.lighting,
      lightingRigId: frameB.lightingRigId,
      objects: frameB.renderObjects,
    });

    expect(canvasA.recordedFillStyles.length).toBeGreaterThan(10);
    expect(canvasB.recordedFillStyles.length).toBeGreaterThan(10);
    expect(canvasB.recordedFillStyles).not.toEqual(canvasA.recordedFillStyles);
  });

  it("シナリオ 2: 360°ターンテーブル回転で 0→1→2→4s のスクラブが水平角 0°→90°→180°→360° へ滑らかに回転し、ドリーインでカメラ距離が滑らかに接近する", () => {
    expect(CAMERA_MOTION_PRESETS).toHaveLength(5);

    // 基準カメラを yaw = 0°, distance = 8.0 に設定
    scene3dActions.updateCamera({ yawDeg: 0, pitchDeg: 14, distance: 8.0, fovDeg: 45 });
    scene3dActions.setCameraMotionDurationSec(4);
    scene3dActions.setCameraMotionPreset("turntable_360");

    const sampleTimesSec = [0, 1, 2, 4];
    const observedYaws: number[] = [];
    const projectedLeadX: number[] = [];

    for (const sec of sampleTimesSec) {
      scene3dActions.setCameraMotionTimeSec(sec);
      const frame = evaluateScene3DAtTime(getScene3DState());
      observedYaws.push(frame.camera.yawDeg);

      const plan = buildScene3DRenderPlan({
        width: 800,
        height: 450,
        camera: frame.camera,
        lighting: frame.lighting,
        lightingRigId: frame.lightingRigId,
        objects: frame.renderObjects,
      });
      expect(plan.stats.drawnTriangles).toBeGreaterThan(0);
      projectedLeadX.push(plan.triangles[0].points[0][0]);
    }

    expect(observedYaws[0]).toBeCloseTo(0, 2);
    expect(observedYaws[1]).toBeCloseTo(90, 2);
    expect(observedYaws[2]).toBeCloseTo(180, 2);
    expect(observedYaws[3]).toBeCloseTo(360, 2);
    // 0s と 1s で実レンダリング投影座標も明確に変化している
    expect(Math.abs(projectedLeadX[1] - projectedLeadX[0])).toBeGreaterThan(1);

    // ドリーイン接近：時刻が進むにつれてカメラ距離が単調かつ滑らかに減少する
    scene3dActions.setCameraMotionPreset("dolly_in");
    const dollyDistances = [0, 1, 2, 3, 4].map((sec) => {
      scene3dActions.setCameraMotionTimeSec(sec);
      return evaluateScene3DAtTime(getScene3DState()).camera.distance;
    });

    expect(dollyDistances[0]).toBeCloseTo(8.0, 2);
    for (let i = 1; i < dollyDistances.length; i += 1) {
      expect(dollyDistances[i]).toBeLessThan(dollyDistances[i - 1]);
    }
    expect(dollyDistances[dollyDistances.length - 1]).toBeLessThan(5.0);

    // シネマティック回り込み：水平角・仰角アーク・ズームが同時に変化する
    const cinematicStart = evaluateCameraMotionAtTime(
      DEFAULT_CAMERA_3D,
      { ...createDefaultCameraMotionConfig(), presetId: "cinematic_orbit", durationSec: 4 },
      0,
    );
    const cinematicMid = evaluateCameraMotionAtTime(
      DEFAULT_CAMERA_3D,
      { ...createDefaultCameraMotionConfig(), presetId: "cinematic_orbit", durationSec: 4 },
      2,
    );
    const cinematicEnd = evaluateCameraMotionAtTime(
      DEFAULT_CAMERA_3D,
      { ...createDefaultCameraMotionConfig(), presetId: "cinematic_orbit", durationSec: 4 },
      4,
    );
    expect(cinematicMid.yawDeg).toBeGreaterThan(cinematicStart.yawDeg);
    expect(cinematicEnd.yawDeg).toBeGreaterThan(cinematicMid.yawDeg);
    expect(cinematicMid.pitchDeg).toBeGreaterThan(cinematicStart.pitchDeg);
    expect(cinematicEnd.distance).toBeLessThan(cinematicStart.distance);
  });

  it("シナリオ 3: カスタム A→B 軌道で A記憶・B記憶（easeInOut）が中間時刻 t=0.5 で正確に補間され、ストア永続化・旧シーン互換・実画面 UI がすべて整合する", () => {
    // 1. Keyframe A を記憶
    scene3dActions.updateCamera({
      target: { x: 0, y: 0.5, z: 0 },
      yawDeg: -40,
      pitchDeg: 10,
      distance: 10,
      fovDeg: 50,
    });
    scene3dActions.setCameraMotionPreset("custom_ab");
    scene3dActions.setCameraMotionDurationSec(4);
    scene3dActions.setCameraMotionEasing("easeInOut");
    scene3dActions.captureCameraMotionKeyframeA();

    // 2. カメラを動かして Keyframe B を記憶
    scene3dActions.updateCamera({
      target: { x: 0, y: 1.5, z: 0 },
      yawDeg: 40,
      pitchDeg: 30,
      distance: 4,
      fovDeg: 34,
    });
    scene3dActions.captureCameraMotionKeyframeB();

    // 3. t = 0s, t = 1s (u=0.25), t = 2s (u=0.5), t = 4s (u=1.0) を評価
    const poseStart = evaluateScene3DAtTime(getScene3DState(), 0).camera;
    const poseQuarter = evaluateScene3DAtTime(getScene3DState(), 1000).camera;
    const poseMid = evaluateScene3DAtTime(getScene3DState(), 2000).camera;
    const poseEnd = evaluateScene3DAtTime(getScene3DState(), 4000).camera;

    expect(poseStart.yawDeg).toBeCloseTo(-40, 2);
    expect(poseStart.distance).toBeCloseTo(10, 2);
    expect(poseStart.pitchDeg).toBeCloseTo(10, 2);
    expect(poseStart.fovDeg).toBeCloseTo(50, 2);

    // easeInOut の 0.25 時点は線形（-20°）より緩やかにスタートしている
    expect(poseQuarter.yawDeg).toBeGreaterThan(-40);
    expect(poseQuarter.yawDeg).toBeLessThan(-20);

    // easeInOut の中間 t = 0.5（2.00s）は A と B のちょうど中点
    expect(poseMid.yawDeg).toBeCloseTo(0, 2);
    expect(poseMid.pitchDeg).toBeCloseTo(20, 2);
    expect(poseMid.distance).toBeCloseTo(7, 2);
    expect(poseMid.fovDeg).toBeCloseTo(42, 2);
    expect(poseMid.target.y).toBeCloseTo(1.0, 2);

    expect(poseEnd.yawDeg).toBeCloseTo(40, 2);
    expect(poseEnd.distance).toBeCloseTo(4, 2);

    // 4. 照明・質感・カメラ軌道の永続化スナップショット往復と、旧シーン（フィールド未定義）後方互換復元を検証
    const selectedId = getScene3DState().selectedObjectId;
    if (selectedId) {
      scene3dActions.setObjectMaterialPreset(selectedId, "metallic_gold");
    }
    scene3dActions.setLightingRig("golden_sunset");
    scene3dActions.setCameraMotionTimeSec(2);

    const exported = exportScene3DStateSnapshot(getScene3DState());
    scene3dActions.reset();
    expect(getScene3DState().lightingRigId).toBe("three_point");
    expect(getScene3DState().cameraMotion.presetId).toBe("static");

    scene3dActions.loadScene3DSnapshot(exported);
    const restored = getScene3DState();
    expect(restored.lightingRigId).toBe("golden_sunset");
    expect(restored.cameraMotion.presetId).toBe("custom_ab");
    expect(restored.cameraMotion.easing).toBe("easeInOut");
    expect(restored.cameraMotion.durationSec).toBe(4);
    expect(restored.cameraMotion.currentTimeSec).toBeCloseTo(2, 2);
    expect(restored.cameraMotion.keyframeA?.yawDeg).toBeCloseTo(-40, 2);
    expect(restored.cameraMotion.keyframeB?.yawDeg).toBeCloseTo(40, 2);
    expect(restored.objects.find((o) => o.id === selectedId)?.materialPreset).toBe("metallic_gold");

    // 旧バージョン保存データ（lightingRigId / cameraMotion / materialPreset 欠落）も安全に復元できる
    const legacyHydrated = hydrateScene3DStateSnapshot({
      camera: DEFAULT_CAMERA_3D,
      timelineDurationMs: 6000,
      currentTimeMs: 500,
    });
    expect(legacyHydrated.lightingRigId).toBe("three_point");
    expect(legacyHydrated.cameraMotion.presetId).toBe("static");
    expect(legacyHydrated.currentTimeMs).toBe(500);

    // 5. Scene3DStudioPanel 実画面に照明・質感・カメラ軌道＆A/B記憶 UI が揃い、専門用語や送信先欠落が無い
    const html = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        onCaptureCompositeFrame: () => {},
        onSendToTimeline: () => {},
      }),
    );
    expect(html).not.toMatch(/Rust|FFmpeg/i);
    expect(html).toContain('data-testid="scene3d-lighting-rig-pills"');
    expect(html).toContain("3点照明");
    expect(html).toContain("ネオン");
    expect(html).toContain("夕暮れ");
    expect(html).toContain("白スタジオ");
    expect(html).toContain("暗室リム");

    expect(html).toContain('data-testid="scene3d-material-preset-pills"');
    expect(html).toContain("マット");
    expect(html).toContain("グロス");
    expect(html).toContain("金属・金");
    expect(html).toContain("金属・銀");
    expect(html).toContain("ネオン発光");
    expect(html).toContain("ガラス");

    expect(html).toContain('data-testid="scene3d-camera-motion-pills"');
    expect(html).toContain("360°回転");
    expect(html).toContain("ドリーイン");
    expect(html).toContain("シネマ回り込み");
    expect(html).toContain("A→B 軌道");
    expect(html).toContain('data-testid="scene3d-custom-ab-controls"');
    expect(html).toContain('data-scene3d-capture-kfa="true"');
    expect(html).toContain('data-scene3d-capture-kfb="true"');
    expect(html).toContain('data-testid="scene3d-duration-selector"');
    expect(html).toContain('data-testid="scene3d-motion-scrub"');
    expect(html).toContain('data-testid="scene3d-send-photo-btn"');
    expect(html).toContain('data-testid="scene3d-send-timeline-btn"');
  });

  it("シナリオ 4 (Issue #261): A→B 軌道の始点A記憶・終点B記憶に日本語ツールチップと役割案内が備わり、上部バー1段構成と日本語 HUD・表示切替へ統一されている", () => {
    scene3dActions.setCameraMotionPreset("custom_ab");

    const beforeCaptureHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        onCaptureCompositeFrame: () => {},
        onSendToTimeline: () => {},
      }),
    );

    // 1. 始点A記憶 / 終点B記憶のラベル・ツールチップ・aria-label・2点補間ガイド・軌跡キーとの区別
    expect(beforeCaptureHtml).toContain('data-testid="scene3d-custom-ab-guide"');
    expect(beforeCaptureHtml).toContain("2点補間:");
    expect(beforeCaptureHtml).toMatch(
      /data-scene3d-capture-kfa="true"[^>]*title="現在のカメラ位置を「A→B 軌道」の開始点として記憶"/,
    );
    expect(beforeCaptureHtml).toMatch(
      /data-scene3d-capture-kfa="true"[^>]*aria-label="現在のカメラ位置を「A→B 軌道」の開始点として記憶"/,
    );
    expect(beforeCaptureHtml).toContain(">始点A記憶<");

    expect(beforeCaptureHtml).toMatch(
      /data-scene3d-capture-kfb="true"[^>]*title="現在のカメラ位置を「A→B 軌道」の終了点として記憶"/,
    );
    expect(beforeCaptureHtml).toMatch(
      /data-scene3d-capture-kfb="true"[^>]*aria-label="現在のカメラ位置を「A→B 軌道」の終了点として記憶"/,
    );
    expect(beforeCaptureHtml).toContain(">終点B記憶<");

    expect(beforeCaptureHtml).toMatch(
      /data-testid="scene3d-multi-camera-kf-btn"[^>]*title="[^"]*多点カメラ軌跡キーフレーム[^"]*"/,
    );
    expect(beforeCaptureHtml).toContain("軌跡キー (0)");

    // A・B を記録した後は記憶済ラベルへ切り替わる
    scene3dActions.captureCameraMotionKeyframeA();
    scene3dActions.captureCameraMotionKeyframeB();
    const afterCaptureHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        onCaptureCompositeFrame: () => {},
        onSendToTimeline: () => {},
      }),
    );
    expect(afterCaptureHtml).toContain(">始点A記憶済<");
    expect(afterCaptureHtml).toContain(">終点B記憶済<");

    // 2. HUD・ツールバーに英語専門表記が残らず、自然な日本語表記へ統一されている
    expect(afterCaptureHtml).not.toMatch(/\b(Yaw|Pitch|Dist|FOV|Wire)\b/);
    expect(afterCaptureHtml).not.toContain("Fusion 3D");
    expect(afterCaptureHtml).toContain("3D スタジオ");
    expect(afterCaptureHtml).toContain(">ワイヤー<");
    expect(afterCaptureHtml).toContain('data-testid="scene3d-viewport-hud"');
    expect(afterCaptureHtml).toContain("水平 ");
    expect(afterCaptureHtml).toContain("上下 ");
    expect(afterCaptureHtml).toContain("距離 ");
    expect(afterCaptureHtml).toContain("画角 ");

    // 3. 上部ツールバーが 1 段コンパクト（flex-nowrap）で構成され、Photo / タイムライン双方の送信導線を維持
    const headerMatch = afterCaptureHtml.match(
      /<header[^>]*data-testid="scene3d-top-toolbar"[^>]*>/,
    );
    expect(headerMatch).not.toBeNull();
    expect(headerMatch?.[0]).toContain("flex-nowrap");
    expect(headerMatch?.[0]).not.toContain("flex-wrap");
    expect(afterCaptureHtml).toContain('data-testid="scene3d-send-photo-btn"');
    expect(afterCaptureHtml).toContain('data-testid="scene3d-send-timeline-btn"');
    expect(afterCaptureHtml).toContain('data-testid="scene3d-export-drawer-toggle"');
  });
});
