import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SafeZoneOverlay, SafeZoneToolbar } from "../features/timeline/SafeZoneOverlay";
import {
  BROADCAST_ACTION_SAFE_RATIO,
  BROADCAST_TITLE_SAFE_RATIO,
  checkSafeZoneOverlap,
  computeBroadcastSafeZones,
  computeCompositionGuide,
  computeRectIntersection,
  computeSnsSafeZone,
  createDefaultSafeZoneConfig,
  GOLDEN_RATIO_MAJOR,
  GOLDEN_RATIO_MINOR,
  GOLDEN_RATIO_PHI,
  type GuideRect,
  recommendSnsPresetForAspect,
  SAFE_ZONE_GUIDE_OPTIONS,
  type SafeZoneGuideModeId,
  type SnsSafeZonePresetId,
  setSafeZoneOpacity,
  toggleSafeZoneGuide,
} from "../features/timeline/safeZoneGuides";

describe("モニター＆写真ビューア向け構図ガイド・放送安全域・SNS UI 被り禁止領域オーバーレイ利用者シナリオ (Issue #159)", () => {
  it("シナリオ 1: 1080×1920 縦型で TikTok/Reels/Shorts 安全域を算出した際、下部キャプション帯や右端アイコン帯の字幕は危険ゾーン警告となり、中央安全領域内の字幕は安全と判定される", () => {
    const verticalWidth = 1080;
    const verticalHeight = 1920;
    const verticalPresets: readonly SnsSafeZonePresetId[] = [
      "tiktok_9_16",
      "reels_9_16",
      "shorts_9_16",
    ];

    expect(recommendSnsPresetForAspect(verticalWidth, verticalHeight)).toBe("tiktok_9_16");
    expect(recommendSnsPresetForAspect(1920, 1080)).toBe("youtube_16_9");

    // 1. 画面下部キャプション帯に配置した字幕（y = 1580..1720）
    const bottomCaptionSubtitle: GuideRect = {
      x: 120,
      y: 1580,
      width: 820,
      height: 140,
    };

    // 2. 右端アクションボタン群に被る縦書きテロップ（x = 920..1060, y = 960..1360）
    const rightActionIconSubtitle: GuideRect = {
      x: 920,
      y: 960,
      width: 140,
      height: 400,
    };

    // 3. 上部ステータス・タブ帯に被るタイトル帯（y = 40..150）
    const topStatusTitle: GuideRect = {
      x: 180,
      y: 40,
      width: 720,
      height: 110,
    };

    // 4. 中央安全領域内に収まるメイン字幕（x = 120..840, y = 760..920）
    const safeCenterSubtitle: GuideRect = {
      x: 120,
      y: 760,
      width: 720,
      height: 160,
    };

    for (const preset of verticalPresets) {
      const zone = computeSnsSafeZone(preset, verticalWidth, verticalHeight);
      expect(zone.width).toBe(verticalWidth);
      expect(zone.height).toBe(verticalHeight);
      expect(zone.targetAspectLabel).toBe("9:16");

      // safeRect 自体はどの危険ゾーンとも交差しないこと
      for (const danger of zone.dangerZones) {
        expect(computeRectIntersection(zone.safeRect, danger.rect)).toBeNull();
      }

      // 下部キャプション帯の字幕は bottom 危険ゾーン警告になる
      const bottomCheck = checkSafeZoneOverlap(
        bottomCaptionSubtitle,
        preset,
        verticalWidth,
        verticalHeight,
      );
      expect(bottomCheck.isSafe).toBe(false);
      expect(bottomCheck.insideSafeRect).toBe(false);
      expect(bottomCheck.overlaps.some((o) => o.region === "bottom")).toBe(true);
      expect(bottomCheck.totalOverlapRatio).toBeGreaterThan(0.95);
      expect(bottomCheck.warningMessages.length).toBeGreaterThan(0);

      // 自動補正先の recommendedRect へ移動すれば安全判定へ転じる
      const correctedBottom = checkSafeZoneOverlap(
        bottomCheck.recommendedRect,
        preset,
        verticalWidth,
        verticalHeight,
      );
      expect(correctedBottom.isSafe).toBe(true);
      expect(correctedBottom.insideSafeRect).toBe(true);

      // 右端アイコン帯に置いた字幕は right 危険ゾーン警告になる
      const rightCheck = checkSafeZoneOverlap(
        rightActionIconSubtitle,
        preset,
        verticalWidth,
        verticalHeight,
      );
      expect(rightCheck.isSafe).toBe(false);
      expect(rightCheck.overlaps.some((o) => o.region === "right")).toBe(true);
      expect(rightCheck.totalOverlapRatio).toBeGreaterThan(0.8);

      // 上部ステータス帯に置いたタイトルは top 危険ゾーン警告になる
      const topCheck = checkSafeZoneOverlap(topStatusTitle, preset, verticalWidth, verticalHeight);
      expect(topCheck.isSafe).toBe(false);
      expect(topCheck.overlaps.some((o) => o.region === "top")).toBe(true);

      // 中央安全領域内の字幕はすべての縦型 SNS で安全と判定される
      const centerCheck = checkSafeZoneOverlap(
        safeCenterSubtitle,
        preset,
        verticalWidth,
        verticalHeight,
      );
      expect(centerCheck.isSafe).toBe(true);
      expect(centerCheck.withinFrame).toBe(true);
      expect(centerCheck.insideSafeRect).toBe(true);
      expect(centerCheck.overlaps).toHaveLength(0);
      expect(centerCheck.totalOverlapRatio).toBe(0);
      expect(centerCheck.warningMessages).toHaveLength(0);
    }

    // 5. 1920×1080 横型 YouTube プリセットでも下部操作バー被りと中央安全判定が機能する
    const ytBottomScrubberSubtitle: GuideRect = {
      x: 420,
      y: 930,
      width: 1080,
      height: 110,
    };
    const ytCenterSubtitle: GuideRect = {
      x: 360,
      y: 660,
      width: 1200,
      height: 120,
    };
    const ytDangerCheck = checkSafeZoneOverlap(
      ytBottomScrubberSubtitle,
      "youtube_16_9",
      1920,
      1080,
    );
    expect(ytDangerCheck.isSafe).toBe(false);
    expect(ytDangerCheck.overlaps.some((o) => o.region === "bottom")).toBe(true);

    const ytSafeCheck = checkSafeZoneOverlap(ytCenterSubtitle, "youtube_16_9", 1920, 1080);
    expect(ytSafeCheck.isSafe).toBe(true);
    expect(ytSafeCheck.insideSafeRect).toBe(true);
  });

  it("シナリオ 2: 1920×1080 横型と 1080×1920 縦型で三分割線・黄金比・中央十字＆対角線・80%/90% 放送安全域が正確に追従する", () => {
    const viewports = [
      { label: "16:9 横型", width: 1920, height: 1080 },
      { label: "9:16 縦型", width: 1080, height: 1920 },
    ] as const;

    // 黄金比 φ 定数の数学的整合性（φ = 1.618...、長辺 / 短辺 = φ）
    expect(GOLDEN_RATIO_PHI).toBeCloseTo(1.6180339887, 6);
    expect(GOLDEN_RATIO_MINOR + GOLDEN_RATIO_MAJOR).toBeCloseTo(1, 10);
    expect(GOLDEN_RATIO_MAJOR / GOLDEN_RATIO_MINOR).toBeCloseTo(GOLDEN_RATIO_PHI, 8);

    for (const vp of viewports) {
      // 1. 三分割線 (3×3)
      const thirds = computeCompositionGuide("rule_of_thirds", vp.width, vp.height);
      expect(thirds.lines).toHaveLength(4);
      expect(thirds.points).toHaveLength(4);
      expect(thirds.lines[0].x1).toBeCloseTo(vp.width / 3, 6);
      expect(thirds.lines[1].x1).toBeCloseTo((2 * vp.width) / 3, 6);
      expect(thirds.lines[2].y1).toBeCloseTo(vp.height / 3, 6);
      expect(thirds.lines[3].y1).toBeCloseTo((2 * vp.height) / 3, 6);
      expect(thirds.points[0].x).toBeCloseTo(vp.width / 3, 6);
      expect(thirds.points[0].y).toBeCloseTo(vp.height / 3, 6);
      expect(thirds.points[3].x).toBeCloseTo((2 * vp.width) / 3, 6);
      expect(thirds.points[3].y).toBeCloseTo((2 * vp.height) / 3, 6);

      // 2. 黄金比 φ 格子
      const golden = computeCompositionGuide("golden_ratio", vp.width, vp.height);
      expect(golden.lines).toHaveLength(4);
      expect(golden.points).toHaveLength(4);
      expect(golden.lines[0].x1).toBeCloseTo(vp.width * GOLDEN_RATIO_MINOR, 6);
      expect(golden.lines[1].x1).toBeCloseTo(vp.width * GOLDEN_RATIO_MAJOR, 6);
      expect(golden.lines[2].y1).toBeCloseTo(vp.height * GOLDEN_RATIO_MINOR, 6);
      expect(golden.lines[3].y1).toBeCloseTo(vp.height * GOLDEN_RATIO_MAJOR, 6);
      expect(golden.lines[1].x1 / golden.lines[0].x1).toBeCloseTo(GOLDEN_RATIO_PHI, 6);

      // 3. 中央十字＆対角線
      const crosshair = computeCompositionGuide("center_crosshair", vp.width, vp.height);
      expect(crosshair.lines).toHaveLength(4);
      expect(crosshair.points).toHaveLength(1);
      expect(crosshair.points[0]).toEqual({
        id: "center_origin",
        x: vp.width / 2,
        y: vp.height / 2,
      });
      const diagonals = crosshair.lines.filter((line) => line.kind === "diagonal");
      expect(diagonals).toHaveLength(2);
      expect(diagonals[0]).toMatchObject({ x1: 0, y1: 0, x2: vp.width, y2: vp.height });
      expect(diagonals[1]).toMatchObject({ x1: vp.width, y1: 0, x2: 0, y2: vp.height });

      // 4. 放送安全域（アクション 90% / タイトル 80%）
      const broadcast = computeBroadcastSafeZones(vp.width, vp.height);
      expect(broadcast.actionSafe.ratio).toBe(BROADCAST_ACTION_SAFE_RATIO);
      expect(broadcast.titleSafe.ratio).toBe(BROADCAST_TITLE_SAFE_RATIO);

      expect(broadcast.actionSafe.rect.x).toBeCloseTo(vp.width * 0.05, 6);
      expect(broadcast.actionSafe.rect.y).toBeCloseTo(vp.height * 0.05, 6);
      expect(broadcast.actionSafe.rect.width).toBeCloseTo(vp.width * 0.9, 6);
      expect(broadcast.actionSafe.rect.height).toBeCloseTo(vp.height * 0.9, 6);

      expect(broadcast.titleSafe.rect.x).toBeCloseTo(vp.width * 0.1, 6);
      expect(broadcast.titleSafe.rect.y).toBeCloseTo(vp.height * 0.1, 6);
      expect(broadcast.titleSafe.rect.width).toBeCloseTo(vp.width * 0.8, 6);
      expect(broadcast.titleSafe.rect.height).toBeCloseTo(vp.height * 0.8, 6);
    }

    // 具体的な解像度座標の追従（1920×1080 → 1080×1920 で縦横の枠寸法が入れ替わる）
    const landscapeBroadcast = computeBroadcastSafeZones(1920, 1080);
    const portraitBroadcast = computeBroadcastSafeZones(1080, 1920);
    expect(landscapeBroadcast.actionSafe.rect).toEqual({ x: 96, y: 54, width: 1728, height: 972 });
    expect(landscapeBroadcast.titleSafe.rect).toEqual({ x: 192, y: 108, width: 1536, height: 864 });
    expect(portraitBroadcast.actionSafe.rect).toEqual({ x: 54, y: 96, width: 972, height: 1728 });
    expect(portraitBroadcast.titleSafe.rect).toEqual({ x: 108, y: 192, width: 864, height: 1536 });
  });

  it("シナリオ 3: SafeZoneOverlay が pointer-events-none の非破壊 SVG として全モード SSR 描画され、切替ツールバーと不透明度調整・被り警告枠も正しく出力される", () => {
    const allModes: readonly SafeZoneGuideModeId[] = SAFE_ZONE_GUIDE_OPTIONS.map((opt) => opt.id);

    // 1. 全 8 モード個別の非破壊 pointer-events-none SVG SSR 描画確認
    for (const mode of allModes) {
      const isHorizontalPreset = mode === "youtube_16_9";
      const width = isHorizontalPreset ? 1920 : 1080;
      const height = isHorizontalPreset ? 1080 : 1920;

      const html = renderToStaticMarkup(
        createElement(SafeZoneOverlay, {
          width,
          height,
          activeGuides: [mode],
          opacity: 0.8,
        }),
      );

      expect(html).toContain('data-testid="safe-zone-overlay"');
      expect(html).toContain("pointer-events-none");
      expect(html).toContain('data-testid="safe-zone-overlay-svg"');
      expect(html).toContain(`viewBox="0 0 ${width} ${height}"`);
      expect(html).toContain(`data-testid="safe-zone-layer-${mode}"`);
      expect(html).toContain(`data-guide-mode="${mode}"`);
      expect(html).toContain("opacity:0.8");
    }

    // 2. 複合重ね合わせ（三分割 + 放送安全域 + TikTok + 字幕被り検査矩形）とツールバー同時描画
    const noopToggle = () => {};
    const noopOpacity = () => {};
    const noopClear = () => {};

    const combinedHtml = renderToStaticMarkup(
      createElement(SafeZoneOverlay, {
        width: 1080,
        height: 1920,
        activeGuides: ["rule_of_thirds", "broadcast_safe", "tiktok_9_16"],
        opacity: 0.75,
        showToolbar: true,
        onToggleGuide: noopToggle,
        onOpacityChange: noopOpacity,
        onClearAll: noopClear,
        inspectRects: [
          {
            id: "subtitle-danger",
            label: "下部テロップ",
            rect: { x: 100, y: 1620, width: 860, height: 140 },
          },
          {
            id: "subtitle-safe",
            label: "中央テロップ",
            rect: { x: 140, y: 820, width: 700, height: 140 },
          },
        ],
      }),
    );

    expect(combinedHtml).toContain('data-testid="safe-zone-layer-rule_of_thirds"');
    expect(combinedHtml).toContain('data-testid="safe-zone-layer-broadcast_safe"');
    expect(combinedHtml).toContain('data-testid="broadcast-action-safe-rect"');
    expect(combinedHtml).toContain('data-testid="broadcast-title-safe-rect"');
    expect(combinedHtml).toContain("ACTION 90%");
    expect(combinedHtml).toContain("TITLE 80%");
    expect(combinedHtml).toContain('data-testid="safe-zone-layer-tiktok_9_16"');
    expect(combinedHtml).toContain('data-testid="sns-safe-rect-tiktok_9_16"');
    expect(combinedHtml).toContain("TikTok 安全域 (9:16)");
    expect(combinedHtml).toContain('data-testid="safe-zone-inspect-subtitle-danger"');
    expect(combinedHtml).toContain('data-overlap-warning="true"');
    expect(combinedHtml).toContain("UI被り警告: 下部テロップ");
    expect(combinedHtml).toContain('data-testid="safe-zone-inspect-subtitle-safe"');
    expect(combinedHtml).toContain('data-overlap-warning="false"');

    // 3. コンパクト切替ツールバーの全ボタンと不透明度スライダーを確認
    const toolbarHtml = renderToStaticMarkup(
      createElement(SafeZoneToolbar, {
        activeGuides: ["golden_ratio", "reels_9_16"],
        opacity: 0.65,
        onToggleGuide: noopToggle,
        onOpacityChange: noopOpacity,
        onClearAll: noopClear,
      }),
    );

    expect(toolbarHtml).toContain('data-testid="safe-zone-toolbar"');
    expect(toolbarHtml).toContain('data-testid="safe-zone-opacity-slider"');
    expect(toolbarHtml).toContain('data-testid="safe-zone-opacity-value"');
    expect(toolbarHtml).toContain("65%");
    expect(toolbarHtml).toContain('data-testid="safe-zone-clear-all"');
    for (const opt of SAFE_ZONE_GUIDE_OPTIONS) {
      expect(toolbarHtml).toContain(`data-testid="safe-zone-toggle-${opt.id}"`);
      expect(toolbarHtml).toContain(opt.shortLabel);
    }

    // 4. 状態遷移ヘルパー（SNS 排他切替 + 構図ガイド重畳 + 不透明度クランプ）
    let config = createDefaultSafeZoneConfig();
    config = toggleSafeZoneGuide(config, "rule_of_thirds");
    config = toggleSafeZoneGuide(config, "tiktok_9_16");
    expect(config.activeGuides).toEqual(["rule_of_thirds", "tiktok_9_16"]);

    // Reels へ切り替えると TikTok と差し替わり、三分割線は維持される
    config = toggleSafeZoneGuide(config, "reels_9_16");
    expect(config.activeGuides).toEqual(["rule_of_thirds", "reels_9_16"]);

    // 同じボタンを押すとオフになる
    config = toggleSafeZoneGuide(config, "reels_9_16");
    expect(config.activeGuides).toEqual(["rule_of_thirds"]);

    // 不透明度は 0.1〜1.0 に安全クランプされる
    expect(setSafeZoneOpacity(config, 0.01).opacity).toBe(0.1);
    expect(setSafeZoneOpacity(config, 1.5).opacity).toBe(1.0);
    expect(setSafeZoneOpacity(config, 0.6).opacity).toBe(0.6);

    // 5. visible=false 時は SVG オーバーレイを出力しない（非破壊・非表示確認）
    const hiddenHtml = renderToStaticMarkup(
      createElement(SafeZoneOverlay, {
        width: 1080,
        height: 1920,
        activeGuides: ["tiktok_9_16", "rule_of_thirds"],
        visible: false,
      }),
    );
    expect(hiddenHtml).toContain('data-visible="false"');
    expect(hiddenHtml).not.toContain('data-testid="safe-zone-overlay-svg"');
  });
});
