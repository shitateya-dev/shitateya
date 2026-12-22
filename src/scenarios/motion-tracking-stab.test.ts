import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MotionTrackingPanel } from "../features/tracking/MotionTrackingPanel";
import {
  buildFfmpegStabilizationFilters,
  buildSampleCameraShakePath,
  buildSampleTrackingSequence,
  type CameraMotionSample,
  computeStabilizationPath,
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  trackPathToKeyframes,
  trackRegionAcrossFrames,
} from "../features/tracking/motionTrackingMath";

describe("Issue #155: モーショントラッキング（自動追従）＆手ブレ補正（平滑化＆自動クロップ）利用者シナリオ", () => {
  it("シナリオ 1: フレームごとに右下へ移動する被写体を自動追跡 → 実移動座標と ±1px 以内で一致しキーフレーム軌跡および追従配置へ変換できる", () => {
    const frameCount = 10;
    const { frames, initialRegion, expectedPositions } = buildSampleTrackingSequence({
      frameCount,
      width: 96,
      height: 64,
      boxWidth: 14,
      boxHeight: 14,
      startX: 10,
      startY: 8,
      stepX: 4,
      stepY: 3,
      fps: 30,
    });

    // 順方向追跡
    const forward = trackRegionAcrossFrames(frames, initialRegion, {
      direction: "forward",
      searchRadius: 12,
      metric: "hybrid",
      subpixelRefinement: true,
      fps: 30,
    });

    expect(forward.points).toHaveLength(frameCount);
    expect(forward.lostFrameCount).toBe(0);
    expect(forward.averageConfidence).toBeGreaterThan(0.95);

    for (let i = 0; i < frameCount; i += 1) {
      const pt = forward.points[i];
      const expected = expectedPositions[i];
      expect(Math.abs(pt.x - expected.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(pt.y - expected.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(pt.dx - (expected.x - initialRegion.x))).toBeLessThanOrEqual(1);
      expect(Math.abs(pt.dy - (expected.y - initialRegion.y))).toBeLessThanOrEqual(1);
    }

    // 逆方向追跡でも末尾フレームから先頭フレームまで ±1px 以内で一致すること
    const lastExpected = expectedPositions[frameCount - 1];
    const backward = trackRegionAcrossFrames(
      frames,
      {
        x: lastExpected.x,
        y: lastExpected.y,
        width: initialRegion.width,
        height: initialRegion.height,
      },
      {
        direction: "backward",
        startFrameIndex: frameCount - 1,
        searchRadius: 12,
        fps: 30,
      },
    );
    expect(backward.points).toHaveLength(frameCount);
    expect(Math.abs(backward.points[0].x - expectedPositions[0].x)).toBeLessThanOrEqual(1);
    expect(Math.abs(backward.points[0].y - expectedPositions[0].y)).toBeLessThanOrEqual(1);

    // タイムライン既存キーフレーム形式 (positionX / positionY + pan_x / pan_y DTO) へ変換
    const captionAttachment = createDefaultFollowAttachment("caption");
    const bakedCaption = trackPathToKeyframes(forward.points, {
      frameWidth: 96,
      frameHeight: 64,
      coordinateSpace: "normalized",
      attachment: captionAttachment,
      regionSize: { width: initialRegion.width, height: initialRegion.height },
    });

    expect(bakedCaption.positionX).toHaveLength(frameCount);
    expect(bakedCaption.positionY).toHaveLength(frameCount);
    expect(bakedCaption.keyframes).toHaveLength(frameCount * 2);
    expect(bakedCaption.positionX[0].property).toBe("pan_x");
    expect(bakedCaption.positionY[0].property).toBe("pan_y");

    // 末尾フレームのキーフレーム変位が実移動量（右下移動 + テロップ Y オフセット）と一致
    const lastIdx = frameCount - 1;
    const totalDx = expectedPositions[lastIdx].x - initialRegion.x;
    const totalDy = expectedPositions[lastIdx].y - initialRegion.y;
    expect(bakedCaption.positionX[lastIdx].pixelValue).toBeCloseTo(
      totalDx + captionAttachment.offsetX,
      0,
    );
    expect(bakedCaption.positionY[lastIdx].pixelValue).toBeCloseTo(
      totalDy + captionAttachment.offsetY,
      0,
    );
    expect(bakedCaption.positionX[lastIdx].value).toBeCloseTo(
      (totalDx + captionAttachment.offsetX) / 96,
      2,
    );

    // モザイク・ぼかしマスク追従では余白倍率 (1.15x) が適用され、被写体中心を追従する
    const bakedMosaic = trackPathToKeyframes(forward.points, {
      frameWidth: 96,
      frameHeight: 64,
      attachment: createDefaultFollowAttachment("mosaic_blur"),
      regionSize: { width: initialRegion.width, height: initialRegion.height },
    });
    expect(bakedMosaic.placements[lastIdx].targetKind).toBe("mosaic_blur");
    expect(bakedMosaic.placements[lastIdx].boxWidth).toBeGreaterThan(initialRegion.width);
    expect(
      Math.abs(
        bakedMosaic.placements[lastIdx].centerX -
          (expectedPositions[lastIdx].x + initialRegion.width * 0.5),
      ),
    ).toBeLessThanOrEqual(1);
  });

  it("シナリオ 2: 細かいジッターを含む揺れ軌跡へ手ブレ補正を適用 → 変位分散が 70% 以上低減され、黒縁防止の必要ズーム倍率と FFmpeg vidstab 式が算出される", () => {
    // 緩やかなパンに細かい高周波ジッターが乗った手持ち撮影軌跡を構築
    const shakySamples: CameraMotionSample[] = Array.from({ length: 40 }, (_, i) => ({
      frameIndex: i,
      timeMs: Math.round((i * 1000) / 30),
      x: i * 1.5 + (i % 2 === 0 ? 18 : -18) + Math.sin(i * 1.7) * 8,
      y: Math.cos(i * 2.1) * 14 + (i % 2 === 0 ? -12 : 12),
      rotationDeg: Math.sin(i * 2.5) * 1.8,
    }));

    // ガウス平滑化（強度 80）
    const gaussianResult = computeStabilizationPath(shakySamples, {
      ...createDefaultStabilizationConfig(),
      mode: "perspective",
      smoothingKernel: "gaussian",
      strength: 80,
      cameraLock: false,
      autoCrop: true,
      maxZoom: 1.35,
      frameWidth: 1920,
      frameHeight: 1080,
    });

    expect(gaussianResult.offsets).toHaveLength(shakySamples.length);
    expect(gaussianResult.rawVariance).toBeGreaterThan(100);
    expect(gaussianResult.stabilizedVariance).toBeLessThan(gaussianResult.rawVariance * 0.3);
    expect(gaussianResult.varianceReductionPercent).toBeGreaterThanOrEqual(70);
    expect(gaussianResult.requiredZoom).toBeGreaterThan(1.0);
    expect(gaussianResult.appliedZoom).toBeGreaterThan(1.0);
    expect(gaussianResult.appliedZoom).toBeLessThanOrEqual(1.35);

    // 移動平均カーネルでも同様に 70% 以上の変位分散低減が得られる
    const movingAvgResult = computeStabilizationPath(shakySamples, {
      mode: "translation",
      smoothingKernel: "moving_average",
      strength: 80,
      autoCrop: true,
      frameWidth: 1920,
      frameHeight: 1080,
    });
    expect(movingAvgResult.varianceReductionPercent).toBeGreaterThanOrEqual(70);
    expect(movingAvgResult.maxCorrectionRotationDeg).toBe(0);

    // カメラロック有効時はさらに高い低減率（95% 以上）と tripod=1 の FFmpeg 式になる
    const lockedResult = computeStabilizationPath(shakySamples, {
      mode: "camera_lock",
      cameraLock: true,
      strength: 80,
      autoCrop: true,
      frameWidth: 1920,
      frameHeight: 1080,
    });
    expect(lockedResult.varianceReductionPercent).toBeGreaterThanOrEqual(95);
    expect(lockedResult.requiredZoom).toBeGreaterThan(1.02);

    // 自動クロップ無効時は適用ズームが 1.0x に留まる
    const noCropResult = computeStabilizationPath(shakySamples, {
      strength: 80,
      autoCrop: false,
    });
    expect(noCropResult.appliedZoom).toBe(1);

    // FFmpeg vidstabdetect / vidstabtransform フィルタ式の確認
    expect(gaussianResult.ffmpegDetectFilter).toContain("vidstabdetect=");
    expect(gaussianResult.ffmpegTransformFilter).toContain("vidstabtransform=");
    expect(gaussianResult.ffmpegTransformFilter).toContain("optalgo=gauss");
    expect(movingAvgResult.ffmpegTransformFilter).toContain("optalgo=avg");
    expect(movingAvgResult.ffmpegTransformFilter).toContain("maxangle=0");
    expect(lockedResult.ffmpegDetectFilter).toContain("tripod=1");
    expect(lockedResult.ffmpegTransformFilter).toContain("tripod=1");

    const withUnsharp = buildFfmpegStabilizationFilters(createDefaultStabilizationConfig(), {
      transformsFile: "clip_01.trf",
      includeUnsharp: true,
    });
    expect(withUnsharp.detect).toContain("result=clip_01.trf");
    expect(withUnsharp.transform).toContain("unsharp=");
  });

  it("シナリオ 3: MotionTrackingPanel の両タブ（被写体追従 / 手ブレ補正）の SSR 描画と 720p 狭幅レイアウト保護確認", () => {
    // 1) 被写体追従タブ
    const trackingHtml = renderToStaticMarkup(
      createElement(MotionTrackingPanel, {
        tab: "tracking",
      }),
    );

    expect(trackingHtml).toContain('data-testid="motion-tracking-panel"');
    expect(trackingHtml).toContain("被写体追従・手ブレ補正");
    expect(trackingHtml).not.toContain("Tracker Studio");
    expect(trackingHtml).toContain('data-tracking-tab="tracking"');
    expect(trackingHtml).toContain('data-tracking-tab="stabilization"');
    expect(trackingHtml).toContain("被写体追従");
    expect(trackingHtml).not.toContain(">モーショントラッキング<");
    expect(trackingHtml).toContain('data-testid="tracking-tab-content"');
    expect(trackingHtml).toContain('data-testid="tracking-region-controls"');
    expect(trackingHtml).toContain("領域の横位置 (X)");
    expect(trackingHtml).toContain("領域の縦位置 (Y)");
    expect(trackingHtml).toContain("領域の幅 (W)");
    expect(trackingHtml).toContain("領域の高さ (H)");
    expect(trackingHtml).toContain('data-testid="tracking-run-forward"');
    expect(trackingHtml).toContain('data-testid="tracking-run-backward"');
    expect(trackingHtml).toContain('data-testid="tracking-run-bidirectional"');
    expect(trackingHtml).toContain("順方向追跡");
    expect(trackingHtml).toContain("逆方向追跡");
    expect(trackingHtml).toContain('data-follow-target="caption"');
    expect(trackingHtml).toContain('data-follow-target="mosaic_blur"');
    expect(trackingHtml).toContain('data-follow-target="sticker_image"');
    expect(trackingHtml).toContain("<span>テロップ</span>");
    expect(trackingHtml).toContain("<span>モザイク</span>");
    expect(trackingHtml).toContain("<span>スタンプ</span>");
    // 720p 狭幅サイドバー保護: 横/縦オフセットやモザイク設定は 1 列配置で X/Y が一目で判別できること
    expect(trackingHtml).toContain("横オフセット (X)");
    expect(trackingHtml).toContain("縦オフセット (Y)");
    expect(trackingHtml).toContain("モザイク粒度");
    expect(trackingHtml).toContain("マスク余白倍率");
    expect(trackingHtml).not.toContain("追従オフセット X");
    expect(trackingHtml).not.toContain("追従オフセット Y");
    expect(trackingHtml).toContain('data-testid="tracking-confidence-graph"');
    expect(trackingHtml).toContain("<svg");
    expect(trackingHtml).toContain('data-testid="tracking-bake-keyframes-button"');
    expect(trackingHtml).toContain("キーフレームへ焼き付け");

    // 2) 手ブレ補正タブ
    const stabilizationHtml = renderToStaticMarkup(
      createElement(MotionTrackingPanel, {
        tab: "stabilization",
        cameraSamples: buildSampleCameraShakePath(24, 30),
      }),
    );

    expect(stabilizationHtml).not.toContain("Tracker Studio");
    expect(stabilizationHtml).toContain('data-testid="stabilization-tab-content"');
    expect(stabilizationHtml).toContain('data-stab-mode="perspective"');
    expect(stabilizationHtml).toContain('data-stab-mode="translation"');
    expect(stabilizationHtml).toContain('data-stab-mode="camera_lock"');
    expect(stabilizationHtml).toContain("パース");
    expect(stabilizationHtml).toContain("平行移動");
    expect(stabilizationHtml).toContain("カメラロック");
    expect(stabilizationHtml).toContain("平滑化強度");
    expect(stabilizationHtml).toContain("自動拡大ズーム上限");
    expect(stabilizationHtml).toContain('data-testid="stab-camera-lock-toggle"');
    expect(stabilizationHtml).toContain('data-testid="stab-auto-crop-toggle"');
    expect(stabilizationHtml).toContain("黒縁自動クロップ");
    expect(stabilizationHtml).toContain('data-testid="stab-preview-graph"');
    expect(stabilizationHtml).toContain('data-testid="stab-metrics-summary"');
    expect(stabilizationHtml).toContain('data-testid="stab-ffmpeg-filter"');
    expect(stabilizationHtml).toContain("vidstabdetect=");
    expect(stabilizationHtml).toContain("vidstabtransform=");
  });
});
