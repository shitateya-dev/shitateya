import { describe, expect, it } from "vitest";
import {
  buildDollyRackFocusPreset,
  buildLateralParallaxPreset,
  type ClipDepthPlaneConfig,
  computeDepthCocPx,
  createDefaultClipDepthPlaneConfig,
  createDefaultDepthCameraConfig,
  evaluateDepthCameraAtMs,
  projectDepthPlaneToScreen,
} from "../features/timeline/depthCameraMath";
import {
  depthCameraStoreActions,
  getDepthCameraState,
} from "../features/timeline/depthCameraStore";

describe("利用者シナリオ: 前景・人物・背景の 2.5D 多層視差とピント移動（Issue #496）", () => {
  it("横移動時に手前ほど大きく -X 方向へ動き、Z 入れ替えで奥行き遮蔽順が切り替わる", () => {
    const planes: Record<string, ClipDepthPlaneConfig> = {
      clip_bg: createDefaultClipDepthPlaneConfig(-3.0),
      clip_subject: createDefaultClipDepthPlaneConfig(0.0),
      clip_fg: createDefaultClipDepthPlaneConfig(1.6),
    };
    const preset = buildLateralParallaxPreset(2000, "clip_subject");
    const cam = {
      ...createDefaultDepthCameraConfig(),
      enabled: true,
      ...preset,
    };

    const evalStart = evaluateDepthCameraAtMs(cam, 0, planes, 1280, 720);
    const evalEnd = evaluateDepthCameraAtMs(cam, 2000, planes, 1280, 720);

    const fg0 = projectDepthPlaneToScreen("clip_fg", planes.clip_fg, evalStart, 1280, 720);
    const fg1 = projectDepthPlaneToScreen("clip_fg", planes.clip_fg, evalEnd, 1280, 720);
    const sub0 = projectDepthPlaneToScreen(
      "clip_subject",
      planes.clip_subject,
      evalStart,
      1280,
      720,
    );
    const sub1 = projectDepthPlaneToScreen("clip_subject", planes.clip_subject, evalEnd, 1280, 720);
    const bg0 = projectDepthPlaneToScreen("clip_bg", planes.clip_bg, evalStart, 1280, 720);
    const bg1 = projectDepthPlaneToScreen("clip_bg", planes.clip_bg, evalEnd, 1280, 720);

    const dxFg = fg1.centerX - fg0.centerX;
    const dxSub = sub1.centerX - sub0.centerX;
    const dxBg = bg1.centerX - bg0.centerX;

    // カメラが +X 方向へ動くので、すべての面は画面上で -X 方向へ動き、手前ほど大きく動く
    expect(dxFg).toBeLessThan(0);
    expect(dxSub).toBeLessThan(0);
    expect(dxBg).toBeLessThan(0);
    expect(Math.abs(dxFg)).toBeGreaterThan(Math.abs(dxSub) + 30);
    expect(Math.abs(dxSub)).toBeGreaterThan(Math.abs(dxBg) + 20);
    expect(Math.abs(dxBg)).toBeGreaterThan(20);

    // 通常の奥行き順: 背景 > 人物 > 前景（距離が大きいほど奥）
    expect(bg0.linearDepth).toBeGreaterThan(sub0.linearDepth);
    expect(sub0.linearDepth).toBeGreaterThan(fg0.linearDepth);

    // 前景を人物より奥（Z = -1.2）へ入れ替えると、人物の方がカメラに近くなる
    const swappedFg = projectDepthPlaneToScreen(
      "clip_fg",
      createDefaultClipDepthPlaneConfig(-1.2),
      evalStart,
      1280,
      720,
    );
    expect(swappedFg.linearDepth).toBeGreaterThan(sub0.linearDepth);
    expect(swappedFg.linearDepth).toBeLessThan(bg0.linearDepth);
  });

  it("人物合焦のまま寄り、途中から遠景へピントを移しても画面上の位置関係が崩れない", () => {
    const planes: Record<string, ClipDepthPlaneConfig> = {
      clip_bg: createDefaultClipDepthPlaneConfig(-3.0),
      clip_subject: createDefaultClipDepthPlaneConfig(0.0),
      clip_fg: createDefaultClipDepthPlaneConfig(1.6),
    };
    const preset = buildDollyRackFocusPreset(3000, "clip_subject", "clip_bg");
    const cam = {
      ...createDefaultDepthCameraConfig(),
      enabled: true,
      ...preset,
    };

    const midMs = Math.round(3000 * 0.55); // 1650ms: 寄り完了・人物合焦
    const rackMidMs = Math.round((midMs + 3000) * 0.5); // 2325ms: ピント移動途中

    const evalStart = evaluateDepthCameraAtMs(cam, 0, planes, 1280, 720);
    const evalDollyEnd = evaluateDepthCameraAtMs(cam, midMs, planes, 1280, 720);
    const evalRackMid = evaluateDepthCameraAtMs(cam, rackMidMs, planes, 1280, 720);
    const evalRackEnd = evaluateDepthCameraAtMs(cam, 3000, planes, 1280, 720);

    // 寄り区間: カメラが人物へ近づいてもピントは人物へ追従し、人物の CoC は 0（くっきり）
    const subAtStart = projectDepthPlaneToScreen(
      "clip_subject",
      planes.clip_subject,
      evalStart,
      1280,
      720,
    );
    const subAtDolly = projectDepthPlaneToScreen(
      "clip_subject",
      planes.clip_subject,
      evalDollyEnd,
      1280,
      720,
    );
    const bgAtDolly = projectDepthPlaneToScreen("clip_bg", planes.clip_bg, evalDollyEnd, 1280, 720);
    const fgAtDolly = projectDepthPlaneToScreen("clip_fg", planes.clip_fg, evalDollyEnd, 1280, 720);

    expect(subAtDolly.widthPx).toBeGreaterThan(subAtStart.widthPx * 1.3);
    expect(subAtDolly.cocPx).toBe(0);
    expect(bgAtDolly.cocPx).toBeGreaterThan(4.0);
    expect(fgAtDolly.cocPx).toBeGreaterThan(3.0);

    // ピント移動途中と完了: ピント距離が人物(3.6)→中間(5.1)→遠景(6.6)へ滑らかに移り、背景ボケが解けて人物がボケる
    expect(evalRackMid.focusDistance).toBeGreaterThan(evalDollyEnd.focusDistance + 0.8);
    expect(evalRackMid.focusDistance).toBeLessThan(evalRackEnd.focusDistance - 0.8);

    const evalRackLate = evaluateDepthCameraAtMs(
      cam,
      Math.round(midMs + (3000 - midMs) * 0.65),
      planes,
      1280,
      720,
    );
    const bgAtRackLate = projectDepthPlaneToScreen(
      "clip_bg",
      planes.clip_bg,
      evalRackLate,
      1280,
      720,
    );
    const subAtRackEnd = projectDepthPlaneToScreen(
      "clip_subject",
      planes.clip_subject,
      evalRackEnd,
      1280,
      720,
    );
    const bgAtRackEnd = projectDepthPlaneToScreen(
      "clip_bg",
      planes.clip_bg,
      evalRackEnd,
      1280,
      720,
    );
    const fgAtRackEnd = projectDepthPlaneToScreen(
      "clip_fg",
      planes.clip_fg,
      evalRackEnd,
      1280,
      720,
    );

    expect(bgAtRackEnd.cocPx).toBe(0);
    expect(subAtRackEnd.cocPx).toBeGreaterThan(4.0);
    expect(bgAtRackLate.cocPx).toBeGreaterThan(0);
    expect(bgAtRackLate.cocPx).toBeLessThan(bgAtDolly.cocPx);

    // 位置関係保持: ピント移動前後で前景・人物・背景の画面中心とサイズが 0.001px 以内で一致
    expect(Math.abs(fgAtRackEnd.centerX - fgAtDolly.centerX)).toBeLessThan(1e-3);
    expect(Math.abs(fgAtRackEnd.widthPx - fgAtDolly.widthPx)).toBeLessThan(1e-3);
    expect(Math.abs(subAtRackEnd.centerX - subAtDolly.centerX)).toBeLessThan(1e-3);
    expect(Math.abs(subAtRackEnd.widthPx - subAtDolly.widthPx)).toBeLessThan(1e-3);
    expect(Math.abs(bgAtRackEnd.centerX - bgAtDolly.centerX)).toBeLessThan(1e-3);
    expect(Math.abs(bgAtRackEnd.widthPx - bgAtDolly.widthPx)).toBeLessThan(1e-3);
  });

  it("ストアの 3 層自動配置・OFF/ON 切替・プロジェクト再読込復元が一致し、錯乱円式が Rust と整合する", () => {
    depthCameraStoreActions.reset();
    depthCameraStoreActions.applyThreeLayerAutoSetup(["clip_bg", "clip_subject", "clip_fg"]);

    const afterSetup = getDepthCameraState();
    expect(afterSetup.camera.enabled).toBe(true);
    expect(afterSetup.clipPlanes.clip_bg?.depthZ).toBe(-3.0);
    expect(afterSetup.clipPlanes.clip_subject?.depthZ).toBe(0.0);
    expect(afterSetup.clipPlanes.clip_fg?.depthZ).toBe(1.6);

    // OFF にしても各層の奥行き設定は失われず、再 ON で戻る
    depthCameraStoreActions.setEnabled(false);
    expect(getDepthCameraState().camera.enabled).toBe(false);
    expect(getDepthCameraState().clipPlanes.clip_fg?.depthZ).toBe(1.6);
    depthCameraStoreActions.setEnabled(true);
    expect(getDepthCameraState().camera.enabled).toBe(true);

    // JSON 往復（.sht 保存→別インスタンス再読込相当）で完全復元される
    const serialized = JSON.parse(
      JSON.stringify({
        camera: getDepthCameraState().camera,
        clipPlanes: getDepthCameraState().clipPlanes,
      }),
    );
    depthCameraStoreActions.reset();
    depthCameraStoreActions.hydrateFromTimeline(
      "proj_reopened",
      serialized.camera,
      serialized.clipPlanes,
    );
    expect(getDepthCameraState().camera).toEqual(serialized.camera);
    expect(getDepthCameraState().clipPlanes).toEqual(serialized.clipPlanes);

    // Rust `compute_depth_coc_px` と同一数式の境界値検証
    expect(computeDepthCocPx(5.0, 5.0, 1.0, 8.0)).toBe(0);
    expect(computeDepthCocPx(5.49, 5.0, 1.0, 8.0)).toBe(0);
    expect(computeDepthCocPx(7.5, 5.0, 1.0, 8.0)).toBeGreaterThan(4.5);
  });
});
