import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { TrimPathMonitorOverlay } from "../features/timeline/TrimPathMonitorOverlay";
import { TrimPathPanel } from "../features/timeline/TrimPathPanel";
import {
  computeTrimPathCompletionFrame,
  evaluateTrimPathAtFrame,
  type TrimPathOverlaySpec,
} from "../features/timeline/trimPathMath";
import {
  trimPathDtoToSpec,
  trimPathSpecToDto,
  trimPathStoreActions,
} from "../features/timeline/trimPathStore";

function createStudioMock(playheadMs = 1000, fps = 10): StudioStateController {
  return {
    playheadMs,
    setPlayheadMs: vi.fn(),
    timeline: {
      projectId: "proj-trim-485",
      width: 1920,
      height: 1080,
      fps,
      totalDurationMs: 5000,
      activeMixPreset: "full_mix",
      audibleTrackIds: [],
      tracks: [],
      duckingRules: [],
      revision: 1,
    },
  } as unknown as StudioStateController;
}

describe("利用者シナリオ: パスのトリミングと先端追従印の編集・差し替え・完了フレーム一致 (Issue #485)", () => {
  beforeEach(() => {
    trimPathStoreActions.reset();
    trimPathStoreActions.setIpcBridge(null);
  });

  afterEach(() => {
    trimPathStoreActions.reset();
    trimPathStoreActions.setIpcBridge(null);
  });

  it("曲がり角を含むL字パスで開始・途中（角前後）・終了の線先端と印の位置・接線向き・完了フレームが常に一致する", () => {
    const lRoute: TrimPathOverlaySpec = {
      id: "route-l",
      name: "道順ルート",
      enabled: true,
      startMs: 200,
      durationMs: 2200,
      drawDurationMs: 1600,
      trimStartPct: 0,
      trimEndPct: 1,
      easing: "linear",
      anchors: [
        { x: 0.15, y: 0.25 },
        { x: 0.65, y: 0.25 },
        { x: 0.65, y: 0.8 },
      ],
      closed: false,
      strokeColorHex: "#00e5ff",
      strokeWidthPx: 8,
      lineCap: "round",
      lineJoin: "round",
      opacity: 1,
      dashed: false,
      dashLengthPx: 18,
      dashGapPx: 12,
      marker: {
        kind: "arrow",
        sizePx: 28,
        colorHex: "#ff3b00",
        borderColorHex: "#ffffff",
        imagePath: null,
        orientToPath: true,
        rotationOffsetDeg: 0,
        visibleAtStart: true,
      },
    };

    const fps = 10;
    const w = 400;
    const h = 224;
    expect(computeTrimPathCompletionFrame(lRoute, fps)).toBe(18);

    // 開始前
    expect(evaluateTrimPathAtFrame(lRoute, 0, fps, w, h)).toBeNull();

    // 開始フレーム (F2): 線未描画、印は始点
    const atStart = evaluateTrimPathAtFrame(lRoute, 2, fps, w, h);
    expect(atStart).not.toBeNull();
    expect(atStart?.polyline).toHaveLength(0);
    expect(atStart?.showMarker).toBe(true);
    expect(atStart?.tip.x).toBeCloseTo(60, 1);
    expect(atStart?.tip.y).toBeCloseTo(56, 1);
    expect(atStart?.markerAngleRad).toBeCloseTo(0, 3);

    // 途中・水平区間 (F10): 線の最終点 == 印先端、右向き (0 rad)
    const atMidHoriz = evaluateTrimPathAtFrame(lRoute, 10, fps, w, h);
    expect(atMidHoriz?.polyline.length).toBeGreaterThanOrEqual(2);
    const lastPt10 = atMidHoriz?.polyline[atMidHoriz.polyline.length - 1];
    expect(lastPt10?.x).toBeCloseTo(atMidHoriz?.tip.x ?? 0, 5);
    expect(lastPt10?.y).toBeCloseTo(atMidHoriz?.tip.y ?? 0, 5);
    expect(atMidHoriz?.markerAngleRad).toBeCloseTo(0, 3);

    // 途中・曲がり角通過後 (F13): 下向き (+PI/2 rad) に自動回転
    const atMidVert = evaluateTrimPathAtFrame(lRoute, 13, fps, w, h);
    expect(atMidVert?.markerAngleRad).toBeCloseTo(Math.PI / 2, 3);

    // 完了フレーム (F18): 線完了と印到着が同時
    const atBeforeEnd = evaluateTrimPathAtFrame(lRoute, 17, fps, w, h);
    const atEnd = evaluateTrimPathAtFrame(lRoute, 18, fps, w, h);
    expect(atBeforeEnd?.isComplete).toBe(false);
    expect(atEnd?.isComplete).toBe(true);
    expect(atEnd?.tip.x).toBeCloseTo(260, 1);
    expect(atEnd?.tip.y).toBeCloseTo(179.2, 1);
  });

  it("経路頂点・曲線ハンドル・所要時間・差し替え画像を変更しても再キーフレーム不要でパネルとモニターSVGが追従しIPCへ同期される", () => {
    const upsertSpy = vi.fn().mockResolvedValue(undefined);
    const removeSpy = vi.fn().mockResolvedValue(undefined);
    trimPathStoreActions.setIpcBridge({
      upsertTrimPath: upsertSpy,
      removeTrimPath: removeSpy,
    });

    // 1. L字ルートを追加 → IPC 同期が走る
    const created = trimPathStoreActions.addPreset("l_route", 200);
    expect(trimPathStoreActions.getSnapshot().trimPaths).toHaveLength(1);
    expect(upsertSpy).toHaveBeenCalledTimes(1);

    // 2. 曲がり角座標変更＋曲線化＋頂点追加＋所要時間・緩急変更
    trimPathStoreActions.updateAnchor(created.id, 1, { x: 0.45, y: 0.78 });
    trimPathStoreActions.toggleAnchorSmoothCurve(created.id, 1);
    trimPathStoreActions.addAnchor(created.id, { x: 0.88, y: 0.28 });
    trimPathStoreActions.updateTrimPath(created.id, (prev) => ({
      ...prev,
      startMs: 200,
      durationMs: 2200,
      drawDurationMs: 1200,
      easing: "ease_in_out",
    }));

    const afterEdit = trimPathStoreActions.getSnapshot().trimPaths[0];
    expect(afterEdit.anchors).toHaveLength(4);
    expect(afterEdit.anchors[1].handleInX).not.toBeNull();
    expect(afterEdit.anchors[1].handleOutX).not.toBeNull();
    expect(computeTrimPathCompletionFrame(afterEdit, 10)).toBe(14);

    // 3. 先端印を差し替え画像へ切替 → DTO 往復で情報が保たれる
    trimPathStoreActions.updateMarker(created.id, {
      kind: "image",
      imagePath: "/assets/custom-pin.png",
      imagePreviewUrl: "data:image/png;base64,iVBORw0KGgo=",
      orientToPath: true,
    });
    const current = trimPathStoreActions.getSnapshot().trimPaths[0];
    const roundTripped = trimPathDtoToSpec(
      trimPathSpecToDto(current),
      current.marker.imagePreviewUrl,
    );
    expect(roundTripped.marker.kind).toBe("image");
    expect(roundTripped.marker.imagePath).toBe("/assets/custom-pin.png");
    expect(roundTripped.drawDurationMs).toBe(1200);
    expect(roundTripped.anchors).toHaveLength(4);

    // 4. TrimPathPanel と TrimPathMonitorOverlay の SSR 出力を検証
    const studio = createStudioMock(800, 10);
    const panelHtml = renderToStaticMarkup(createElement(TrimPathPanel, { studio }));
    expect(panelHtml).toContain("pro-trim-path-section");
    expect(panelHtml).toContain("1 件");
    expect(panelHtml).toContain("F14");
    expect(panelHtml).toContain("trim-path-mini-canvas");
    expect(panelHtml).toContain("trim-path-tip-marker-image");

    const monitorHtml = renderToStaticMarkup(
      createElement(TrimPathMonitorOverlay, {
        trimPaths: [current],
        playheadMs: 800,
        fps: 10,
        width: 1920,
        height: 1080,
      }),
    );
    expect(monitorHtml).toContain("trim-path-monitor-overlay");
    expect(monitorHtml).toContain(`trim-path-stroke-${current.id}`);
    expect(monitorHtml).toContain("trim-path-tip-marker-image");
    expect(monitorHtml).toContain("data:image/png;base64,iVBORw0KGgo=");

    // 5. 削除時に removeTrimPath IPC が呼ばれる
    trimPathStoreActions.removeTrimPath(created.id);
    expect(trimPathStoreActions.getSnapshot().trimPaths).toHaveLength(0);
    expect(removeSpy).toHaveBeenCalledWith(created.id);
  });
});
