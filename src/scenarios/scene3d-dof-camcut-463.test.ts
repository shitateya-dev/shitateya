/**
 * 利用者シナリオテスト（Issue #463）:
 * 3D モデルを用いた商品紹介・映像演出を行う制作者が、3D スタジオのカメラタブで
 * 被写界深度（Z-Buffer ボケ）とマルチカメラ瞬時カット割り（ホールド）を設定した際、
 * 1. 被写界深度プリセット・自動ピント合わせにより、ピント面オブジェクトはボケ 0px のまま
 *    前後オブジェクトへ錯乱円ボケが計算され、Canvas 2D プレビュー描画へ反映されること
 * 2. カメラキーフレームの「滑らか移動 / 瞬時カット（ホールド）」切替およびワンクリック
 *    「3アングル・カット割り（正面→斜めアップ→俯瞰）」プリセットが、次カット直前まで
 *    ドリフトゼロで視点を保持し到達時刻で瞬時に切り替えること
 * 3. スナップショット保存・復元および Rust 書き出し用 `toRustScene3DDto`（`dof` と
 *    `camera_keyframes[].hold`）へ全設定が欠落なく直列化・同期されること
 * 4. 3D スタジオパネル UI がエラーなく描画され、被写界深度・カット割り操作契約を維持すること
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { toRustScene3DDto } from "../features/audio/audio3dIpcBridge";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import {
  computeScene3DDofBlurPx,
  DEFAULT_SCENE3D_DOF,
  resolveScene3DDofFocusDistance,
  SCENE3D_DOF_PRESETS,
} from "../features/scene3d/scene3dDof";
import { buildScene3DRenderPlan, renderScene3DToCanvas } from "../features/scene3d/scene3dRenderer";
import {
  evaluateScene3DAtTime,
  exportScene3DStateSnapshot,
  getScene3DState,
  hydrateScene3DStateSnapshot,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

function createTrackingMockCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  appliedFilters: string[];
} {
  const appliedFilters: string[] = [];
  let currentFilter = "none";
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "round",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    get filter() {
      return currentFilter;
    },
    set filter(val: string) {
      currentFilter = val;
      appliedFilters.push(val);
    },
    clearRect() {},
    fillRect() {},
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
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, appliedFilters };
}

describe("Issue #463: 3D 被写界深度（カメラボケ）& マルチカメラ瞬時カット割りシナリオ", () => {
  beforeEach(() => {
    scene3dActions.reset();
  });

  it("シナリオ 1: 被写界深度プリセットと自動ピントにより、ピント面は鮮明なまま前後オブジェクトのみボケが適用される", () => {
    // 既存オブジェクトを整理し、手前・ピント面・奥の 3 物体を配置
    const front = scene3dActions.addPrimitive("cube", "手前キューブ");
    scene3dActions.updateObjectTransform(front.id, { position: { x: -1.4, y: 0.65, z: 2.2 } });

    const focus = scene3dActions.addPrimitive("cube", "主役キューブ");
    scene3dActions.updateObjectTransform(focus.id, {
      position: { x: 0.0, y: 0.65, z: 0.0 },
      scale: { x: 0.55, y: 0.55, z: 0.55 },
    });

    const back = scene3dActions.addPrimitive("cube", "奥キューブ");
    scene3dActions.updateObjectTransform(back.id, { position: { x: 1.5, y: 0.65, z: -3.2 } });

    scene3dActions.updateCamera({
      target: { x: 0, y: 0.65, z: 0 },
      distance: 6.0,
      yawDeg: 0,
      pitchDeg: 0,
      fovDeg: 45,
    });

    // プリセット「シネマ浅深度」を適用（自動ピント ON）
    scene3dActions.applyDofPreset("cinema_shallow");
    const stateAfterPreset = getScene3DState();
    expect(stateAfterPreset.dof.enabled).toBe(true);
    expect(stateAfterPreset.dof.autoFocusSubject).toBe(true);
    expect(stateAfterPreset.dof.blurRadius).toBeCloseTo(9.0, 2);

    const resolvedFocus = resolveScene3DDofFocusDistance(
      stateAfterPreset.dof,
      stateAfterPreset.camera,
    );
    expect(resolvedFocus).toBeCloseTo(6.0, 2);

    // 錯乱円計算: ピント面(6.0)は 0px、手前(3.8)と奥(9.2)は明確なボケ半径
    expect(computeScene3DDofBlurPx(6.0, stateAfterPreset.dof, resolvedFocus)).toBe(0);
    expect(computeScene3DDofBlurPx(3.8, stateAfterPreset.dof, resolvedFocus)).toBeGreaterThan(4.0);
    expect(computeScene3DDofBlurPx(9.2, stateAfterPreset.dof, resolvedFocus)).toBeGreaterThan(5.0);

    // Canvas レンダープランと実描画でピント面は blur=0、前後オブジェクトへ blur フィルタが適用される
    const frame = evaluateScene3DAtTime(stateAfterPreset);
    const threeObjects = frame.renderObjects.filter((o) =>
      [front.id, focus.id, back.id].includes(o.id),
    );
    const plan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: frame.camera,
      lighting: frame.lighting,
      environment: frame.environment,
      dof: frame.dof,
      objects: threeObjects,
    });

    expect(plan.stats.dofActive).toBe(true);
    expect(plan.stats.dofBlurredTriangleCount).toBeGreaterThan(0);

    const focusTris = plan.triangles.filter((t) => t.objectId === focus.id);
    const backTris = plan.triangles.filter((t) => t.objectId === back.id);
    const frontTris = plan.triangles.filter((t) => t.objectId === front.id);
    expect(focusTris.length).toBeGreaterThan(0);
    expect(backTris.length).toBeGreaterThan(0);
    expect(frontTris.length).toBeGreaterThan(0);

    const avgFocusBlur =
      focusTris.reduce((sum, t) => sum + (t.dofBlurPx ?? 0), 0) / focusTris.length;
    const avgBackBlur = backTris.reduce((sum, t) => sum + (t.dofBlurPx ?? 0), 0) / backTris.length;
    const avgFrontBlur =
      frontTris.reduce((sum, t) => sum + (t.dofBlurPx ?? 0), 0) / frontTris.length;
    expect(avgFocusBlur).toBeLessThan(1.5);
    expect(avgBackBlur).toBeGreaterThan(5.0);
    expect(avgFrontBlur).toBeGreaterThan(4.0);
    expect(avgBackBlur).toBeGreaterThan(avgFocusBlur * 4);
    expect(avgFrontBlur).toBeGreaterThan(avgFocusBlur * 3);

    // ポートレート背景ボケ（ピント幅 1.4）では主役キューブ全体がピント帯に収まり 0px 鮮明
    scene3dActions.applyDofPreset("portrait_bokeh");
    const portraitFrame = evaluateScene3DAtTime(getScene3DState());
    const portraitPlan = buildScene3DRenderPlan({
      width: 640,
      height: 360,
      camera: portraitFrame.camera,
      lighting: portraitFrame.lighting,
      environment: portraitFrame.environment,
      dof: portraitFrame.dof,
      objects: portraitFrame.renderObjects.filter((o) =>
        [front.id, focus.id, back.id].includes(o.id),
      ),
    });
    const portraitFocusMax = Math.max(
      ...portraitPlan.triangles.filter((t) => t.objectId === focus.id).map((t) => t.dofBlurPx ?? 0),
    );
    expect(portraitFocusMax).toBeLessThan(0.25);

    // Canvas 2D コンテキストで blur(...) フィルタが適用され終了時に "none" へ戻る
    const { ctx, appliedFilters } = createTrackingMockCanvasContext();
    renderScene3DToCanvas(ctx, {
      width: 640,
      height: 360,
      camera: frame.camera,
      lighting: frame.lighting,
      environment: frame.environment,
      dof: frame.dof,
      objects: threeObjects,
    });
    expect(appliedFilters.some((f) => f.startsWith("blur("))).toBe(true);
    expect(appliedFilters[appliedFilters.length - 1]).toBe("none");

    // 「標準（くっきり）」へ戻すと DoF が無効化される
    scene3dActions.applyDofPreset("sharp");
    expect(getScene3DState().dof.enabled).toBe(false);
  });

  it("シナリオ 2: 3アングル・カット割りプリセットとホールド切替が瞬時カットと滑らか移動を正確に切り分ける", () => {
    scene3dActions.setTimelineDurationMs(3000);
    scene3dActions.applyMultiAngleCutPreset();

    const s = getScene3DState();
    expect(s.cameraMotion.presetId).toBe("static");
    expect(s.cameraKeyframes).toHaveLength(3);
    expect(s.cameraKeyframes[0].timeMs).toBe(0);
    expect(s.cameraKeyframes[0].hold).toBe(true);
    expect(s.cameraKeyframes[1].timeMs).toBe(1000);
    expect(s.cameraKeyframes[1].hold).toBe(true);
    expect(s.cameraKeyframes[2].timeMs).toBe(2000);

    // カット1 (0ms..999ms): ドリフトゼロで正面姿勢を維持
    const at0 = evaluateScene3DAtTime(s, 0).camera;
    const at500 = evaluateScene3DAtTime(s, 500).camera;
    const at950 = evaluateScene3DAtTime(s, 950).camera;
    expect(at500.yawDeg).toBe(at0.yawDeg);
    expect(at500.distance).toBe(at0.distance);
    expect(at950.yawDeg).toBe(at0.yawDeg);
    expect(at950.fovDeg).toBe(at0.fovDeg);

    // カット2 (1000ms..1999ms): 到達時刻で瞬時に斜めアップへ切り替わり、1900ms まで完全維持
    const at1000 = evaluateScene3DAtTime(s, 1000).camera;
    const at1500 = evaluateScene3DAtTime(s, 1500).camera;
    const at1900 = evaluateScene3DAtTime(s, 1900).camera;
    expect(at1000.yawDeg).toBeCloseTo(38, 3);
    expect(at1000.distance).toBeCloseTo(3.6, 3);
    expect(at1500.yawDeg).toBe(at1000.yawDeg);
    expect(at1900.distance).toBe(at1000.distance);

    // カット3 (2000ms以降): 俯瞰へ瞬時切替
    const at2000 = evaluateScene3DAtTime(s, 2000).camera;
    expect(at2000.pitchDeg).toBeCloseTo(58, 3);
    expect(at2000.distance).toBeCloseTo(6.8, 3);

    // 1点目のホールドを解除すると、0ms〜1000ms 間が滑らか補間へ戻る
    scene3dActions.setCameraKeyframeHold(0, false);
    const sSmooth = getScene3DState();
    expect(sSmooth.cameraKeyframes[0].hold).toBe(false);
    const midSmooth = evaluateScene3DAtTime(sSmooth, 500).camera;
    expect(midSmooth.yawDeg).toBeGreaterThan(5);
    expect(midSmooth.yawDeg).toBeLessThan(35);
  });

  it("シナリオ 3: DoF 設定とカメラキーフレーム hold フラグがスナップショット往復および Rust IPC DTO へ完全に同期される", () => {
    scene3dActions.setTimelineDurationMs(3000);
    scene3dActions.applyMultiAngleCutPreset();
    scene3dActions.updateDof({
      enabled: true,
      autoFocusSubject: false,
      focusDistance: 7.2,
      focusRange: 0.9,
      blurRadius: 10.5,
    });

    const snapshot = exportScene3DStateSnapshot(getScene3DState());
    expect(snapshot.dof?.enabled).toBe(true);
    expect(snapshot.dof?.autoFocusSubject).toBe(false);
    expect(snapshot.dof?.focusDistance).toBeCloseTo(7.2, 3);
    expect(snapshot.dof?.focusRange).toBeCloseTo(0.9, 3);
    expect(snapshot.dof?.blurRadius).toBeCloseTo(10.5, 3);
    expect(snapshot.cameraKeyframes.map((k) => Boolean(k.hold))).toEqual([true, true, false]);

    scene3dActions.reset();
    expect(getScene3DState().dof).toEqual(DEFAULT_SCENE3D_DOF);

    const hydrated = hydrateScene3DStateSnapshot(snapshot);
    expect(hydrated.dof.enabled).toBe(true);
    expect(hydrated.dof.autoFocusSubject).toBe(false);
    expect(hydrated.dof.focusDistance).toBeCloseTo(7.2, 3);
    expect(hydrated.dof.focusRange).toBeCloseTo(0.9, 3);
    expect(hydrated.dof.blurRadius).toBeCloseTo(10.5, 3);
    expect(hydrated.cameraKeyframes.map((k) => Boolean(k.hold))).toEqual([true, true, false]);

    // Rust `Scene3D` JSON 書き出し DTO へ同一値が欠落なく直列化される
    const rustDto = toRustScene3DDto(hydrated);
    expect(rustDto.dof).toEqual({
      enabled: true,
      focus_distance: 7.2,
      focus_range: 0.9,
      blur_radius: 10.5,
      auto_focus_subject: false,
    });
    expect(rustDto.camera_keyframes).toHaveLength(3);
    expect(rustDto.camera_keyframes.map((k) => k.hold)).toEqual([true, true, false]);
  });

  it("シナリオ 4: 4 種の被写界深度プリセット定義と 3D スタジオパネル描画が破綻しない", () => {
    expect(SCENE3D_DOF_PRESETS.map((p) => p.id)).toEqual([
      "sharp",
      "portrait_bokeh",
      "macro_bokeh",
      "cinema_shallow",
    ]);
    const markup = renderToStaticMarkup(createElement(Scene3DStudioPanel));
    expect(markup).toContain("scene3d-studio-panel");
    expect(markup).toContain("カメラ");
  });
});
