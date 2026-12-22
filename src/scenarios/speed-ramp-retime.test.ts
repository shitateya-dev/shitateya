import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createSpeedRampPanelActions, SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import {
  applySpeedRampPreset,
  computeRetimedDurationMs,
  createDefaultSpeedRampConfig,
  evaluateSpeedAtSourceTime,
  formatDurationSeconds,
  generateSpeedRampCurveSvgPath,
  insertFreezeFrame,
  mapOutputTimeToSourceTime,
  mapSourceTimeToOutputTime,
  SPEED_RAMP_PRESETS,
  type SpeedRampConfig,
  svgPointToSpeedRamp,
} from "../features/timeline/speedRampCurve";

describe("スピードランプ＆リタイムカーブ / 逆再生 / フリーズフレーム / 補間方式 利用者シナリオ (Issue #166)", () => {
  it("シナリオ 1: 複数のスムーズ速度点 (2.0x -> 0.5x -> 1.0x) を設定したスピードランプで、変化後の実再生長さと各出力時刻の参照元位置・実効速度が破綻なく連続計算される", () => {
    const sourceDurationMs = 4000;

    // 1) 2.0x (0ms) -> 0.5x (2000ms) -> 1.0x (4000ms) のスムーズな加減速カーブ
    const rampConfig: SpeedRampConfig = {
      points: [
        { id: "p0", sourceTimeMs: 0, speed: 2.0, ease: "smooth" },
        { id: "p1", sourceTimeMs: 2000, speed: 0.5, ease: "smooth" },
        { id: "p2", sourceTimeMs: 4000, speed: 1.0, ease: "smooth" },
      ],
      freezes: [],
      reverse: false,
      preservePitch: true,
      interpolation: "optical_flow",
    };

    // 端点・中間点の速度評価（Hermite smoothstep の対称性: u=0.5 で中点速度）
    expect(evaluateSpeedAtSourceTime(rampConfig, 0)).toBeCloseTo(2.0, 6);
    expect(evaluateSpeedAtSourceTime(rampConfig, 1000)).toBeCloseTo(1.25, 6);
    expect(evaluateSpeedAtSourceTime(rampConfig, 2000)).toBeCloseTo(0.5, 6);
    expect(evaluateSpeedAtSourceTime(rampConfig, 3000)).toBeCloseTo(0.75, 6);
    expect(evaluateSpeedAtSourceTime(rampConfig, 4000)).toBeCloseTo(1.0, 6);

    // 滑らかな Hermite カーブでは端点付近の傾きが緩やか（u=0.1 で linear より開始値に近い）
    const speedAt200 = evaluateSpeedAtSourceTime(rampConfig, 200);
    expect(speedAt200).toBeGreaterThan(1.9);
    expect(speedAt200).toBeLessThan(2.0);

    // 変化後の再生長さの数値積分検証:
    // 前半 [0..2000] は平均逆速度 > 1/1.25 より長く (約 2028ms)、後半 [2000..4000] は 0.5x..1.0x なので 2000ms 超 (約 2862ms)
    const retimedDurationMs = computeRetimedDurationMs(rampConfig, sourceDurationMs);
    expect(retimedDurationMs).toBeGreaterThan(4500);
    expect(retimedDurationMs).toBeLessThan(5300);

    // 解析解が存在するリニア減速 (2.0x -> 0.5x over 2000ms) で積分精度を直接検証:
    // ∫_0^2000 dt / (2 - 1.5*t/2000) = (2000 / 1.5) * ln(4) ≈ 1848.3924815 ms
    const linearExactConfig: SpeedRampConfig = {
      points: [
        { id: "lin0", sourceTimeMs: 0, speed: 2.0, ease: "linear" },
        { id: "lin1", sourceTimeMs: 2000, speed: 0.5, ease: "linear" },
      ],
      freezes: [],
      reverse: false,
      preservePitch: true,
      interpolation: "nearest",
    };
    const exactAnalyticalMs = (2000 / 1.5) * Math.log(4);
    expect(computeRetimedDurationMs(linearExactConfig, 2000)).toBeCloseTo(exactAnalyticalMs, 3);

    // 出力時刻 0..retimedDurationMs を 120 等分走査し、単調増加・連続性・境界厳守・逆写像一致を確認
    const steps = 120;
    let prevSourceMs = -1;
    let maxStepJumpMs = 0;
    for (let i = 0; i <= steps; i += 1) {
      const outMs = (i / steps) * retimedDurationMs;
      const sample = mapOutputTimeToSourceTime(rampConfig, outMs, sourceDurationMs);

      expect(sample.isFrozen).toBe(false);
      expect(sample.isReversed).toBe(false);
      expect(sample.sourceTimeMs).toBeGreaterThanOrEqual(0);
      expect(sample.sourceTimeMs).toBeLessThanOrEqual(sourceDurationMs);
      expect(sample.effectiveSpeed).toBeGreaterThanOrEqual(0.5 - 1e-6);
      expect(sample.effectiveSpeed).toBeLessThanOrEqual(2.0 + 1e-6);

      if (prevSourceMs >= 0) {
        expect(sample.sourceTimeMs).toBeGreaterThan(prevSourceMs);
        maxStepJumpMs = Math.max(maxStepJumpMs, sample.sourceTimeMs - prevSourceMs);
      }
      prevSourceMs = sample.sourceTimeMs;

      // 順写像 mapSourceTimeToOutputTime との往復誤差が 0.1ms 未満であること
      const roundTripOut = mapSourceTimeToOutputTime(
        rampConfig,
        sample.sourceTimeMs,
        sourceDurationMs,
      );
      expect(Math.abs(roundTripOut - outMs)).toBeLessThan(0.1);
    }

    // 1ステップあたりの最大進み幅が dt_out * maxSpeed 以内（不連続ジャンプが無い）
    const dtOut = retimedDurationMs / steps;
    expect(maxStepJumpMs).toBeLessThanOrEqual(dtOut * 2.05);

    // 範囲外クランプ時も安全に [0, sourceDurationMs] へ収まる
    expect(mapOutputTimeToSourceTime(rampConfig, -500, sourceDurationMs).sourceTimeMs).toBe(0);
    expect(
      mapOutputTimeToSourceTime(rampConfig, retimedDurationMs + 1000, sourceDurationMs)
        .sourceTimeMs,
    ).toBeCloseTo(sourceDurationMs, 4);

    // 5 種のプロ用プリセットすべてが有効な SVG パスと破綻のない再生長を算出する
    expect(SPEED_RAMP_PRESETS).toHaveLength(5);
    for (const preset of SPEED_RAMP_PRESETS) {
      const presetCfg = applySpeedRampPreset(preset.id, 5000);
      const dur = computeRetimedDurationMs(presetCfg, 5000);
      expect(dur).toBeGreaterThan(500);
      const svg = generateSpeedRampCurveSvgPath(presetCfg, 5000);
      expect(svg.linePath.startsWith("M")).toBe(true);
      expect(svg.points.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("シナリオ 2: フリーズフレーム挿入で指定 ms のあいだ同一元フレームを厳密に保持した後に再生再開し、逆再生 ON では末尾から先頭へ単調かつ滑らかにマッピングされる", () => {
    const sourceDurationMs = 5000;
    const baseConfig = createDefaultSpeedRampConfig();

    // 1) 2000ms の位置に 1200ms のフリーズフレームを挿入
    const { config: frozenConfig, addedFreeze } = insertFreezeFrame(
      baseConfig,
      2000,
      1200,
      sourceDurationMs,
    );
    expect(addedFreeze.sourceTimeMs).toBe(2000);
    expect(addedFreeze.holdDurationMs).toBe(1200);

    // 等速 1.0x (5000ms) + フリーズ 1200ms = ちょうど 6200ms
    const frozenTotalMs = computeRetimedDurationMs(frozenConfig, sourceDurationMs);
    expect(frozenTotalMs).toBeCloseTo(6200, 4);

    // フリーズ前 (out = 1500ms) -> source = 1500ms, isFrozen = false
    const beforeFreeze = mapOutputTimeToSourceTime(frozenConfig, 1500, sourceDurationMs);
    expect(beforeFreeze.isFrozen).toBe(false);
    expect(beforeFreeze.isReversed).toBe(false);
    expect(beforeFreeze.sourceTimeMs).toBeCloseTo(1500, 3);
    expect(beforeFreeze.effectiveSpeed).toBeCloseTo(1.0, 4);

    // フリーズ区間中 [2000ms .. 3200ms) は全域で source = 2000ms 固定・実効速度 0
    for (const sampleOutMs of [2000, 2300, 2600, 3199]) {
      const hold = mapOutputTimeToSourceTime(frozenConfig, sampleOutMs, sourceDurationMs);
      expect(hold.isFrozen).toBe(true);
      expect(hold.sourceTimeMs).toBe(2000);
      expect(hold.effectiveSpeed).toBe(0);
      expect(hold.activeFreezeId).toBe(addedFreeze.id);
    }

    // フリーズ終了直後 (out = 3200ms -> source = 2000ms, out = 4200ms -> source = 3000ms) に隙間なく再開
    const resumeStart = mapOutputTimeToSourceTime(frozenConfig, 3200, sourceDurationMs);
    expect(resumeStart.isFrozen).toBe(false);
    expect(resumeStart.sourceTimeMs).toBeCloseTo(2000, 3);
    expect(resumeStart.effectiveSpeed).toBeCloseTo(1.0, 4);

    const afterResume = mapOutputTimeToSourceTime(frozenConfig, 4200, sourceDurationMs);
    expect(afterResume.isFrozen).toBe(false);
    expect(afterResume.sourceTimeMs).toBeCloseTo(3000, 3);

    const endSample = mapOutputTimeToSourceTime(frozenConfig, 6200, sourceDurationMs);
    expect(endSample.sourceTimeMs).toBeCloseTo(5000, 3);

    // 2) 逆再生 ON (フリーズ併用): 末尾 5000ms から先頭 0ms へ逆向きに進み、2000ms 地点で 1200ms 静止
    const reversedFrozenConfig: SpeedRampConfig = {
      ...frozenConfig,
      reverse: true,
    };
    expect(computeRetimedDurationMs(reversedFrozenConfig, sourceDurationMs)).toBeCloseTo(6200, 4);

    // out = 0 -> source = 5000ms (クリップ末尾)
    const revStart = mapOutputTimeToSourceTime(reversedFrozenConfig, 0, sourceDurationMs);
    expect(revStart.isReversed).toBe(true);
    expect(revStart.isFrozen).toBe(false);
    expect(revStart.sourceTimeMs).toBeCloseTo(5000, 3);

    // out = 1000ms -> source = 4000ms
    const revBeforeHold = mapOutputTimeToSourceTime(reversedFrozenConfig, 1000, sourceDurationMs);
    expect(revBeforeHold.isReversed).toBe(true);
    expect(revBeforeHold.isFrozen).toBe(false);
    expect(revBeforeHold.sourceTimeMs).toBeCloseTo(4000, 3);

    // 逆再生では 5000ms -> 2000ms に 3000ms かかるため、フリーズ帯は out [3000ms .. 4200ms)
    for (const revHoldOut of [3050, 3600, 4150]) {
      const revHold = mapOutputTimeToSourceTime(reversedFrozenConfig, revHoldOut, sourceDurationMs);
      expect(revHold.isReversed).toBe(true);
      expect(revHold.isFrozen).toBe(true);
      expect(revHold.sourceTimeMs).toBe(2000);
      expect(revHold.effectiveSpeed).toBe(0);
    }

    // フリーズ解除後 (out = 5200ms -> source = 1000ms, out = 6200ms -> source = 0ms)
    const revAfterHold = mapOutputTimeToSourceTime(reversedFrozenConfig, 5200, sourceDurationMs);
    expect(revAfterHold.isReversed).toBe(true);
    expect(revAfterHold.isFrozen).toBe(false);
    expect(revAfterHold.sourceTimeMs).toBeCloseTo(1000, 3);

    const revEnd = mapOutputTimeToSourceTime(reversedFrozenConfig, 6200, sourceDurationMs);
    expect(revEnd.isReversed).toBe(true);
    expect(revEnd.sourceTimeMs).toBeCloseTo(0, 3);

    // 全域単調非増加（逆再生で後戻りや飛び越しがないこと）
    let prevRevSource = sourceDurationMs + 1;
    for (let t = 0; t <= 6200; t += 100) {
      const s = mapOutputTimeToSourceTime(reversedFrozenConfig, t, sourceDurationMs);
      expect(s.sourceTimeMs).toBeLessThanOrEqual(prevRevSource + 1e-6);
      prevRevSource = s.sourceTimeMs;
    }
  });

  it("シナリオ 3: SpeedRampPanel の対話ワークフロー（プリセット選択・速度点追加・逆再生＆オプティカルフロー切替・フリーズ挿入・適用）で再生長表示と SVG グラフとコールバックが連動更新される", () => {
    const clipId = "clip_hero_01";
    const sourceDurationMs = 5000;
    let currentConfig = createDefaultSpeedRampConfig();
    const changeHistory: SpeedRampConfig[] = [];
    const onChange = vi.fn((next: SpeedRampConfig) => {
      currentConfig = next;
      changeHistory.push(next);
    });
    const onApply = vi.fn((_id: string, _cfg: SpeedRampConfig, _retimedDurationMs: number) => {});

    const renderPanel = (playheadOffsetMs: number) =>
      renderToStaticMarkup(
        createElement(SpeedRampPanel, {
          clipId,
          sourceDurationMs,
          playheadOffsetMs,
          config: currentConfig,
          onChange,
          onApply,
        }),
      );

    const getActions = (playheadOffsetMs: number) =>
      createSpeedRampPanelActions({
        clipId,
        sourceDurationMs,
        playheadOffsetMs,
        config: currentConfig,
        onChange,
        onApply,
      });

    // 初期状態: 5.00s -> 5.00s、等速 1.00x、全プリセットボタンと補間セレクタが表示される
    const initialHtml = renderPanel(2500);
    expect(initialHtml).toContain('data-testid="speed-ramp-panel"');
    expect(initialHtml).toContain('data-testid="speed-ramp-curve-svg"');
    expect(initialHtml).toContain('data-testid="speed-ramp-duration-readout"');
    expect(initialHtml).toContain("5.00s");
    expect(initialHtml).toContain("ヒーロー減速");
    expect(initialHtml).toContain("早送り→等速");
    expect(initialHtml).toContain("ビート静止ヒット");
    expect(initialHtml).toContain("逆再生巻き戻し");
    expect(initialHtml).toContain("リセット");
    // Issue #341: 1280x720 ノートPC幅でもプリセット文字が省略記号で切れない2列グリッド＋折り返し禁止構成
    expect(initialHtml).toContain(
      'data-testid="speed-ramp-presets" class="grid grid-cols-2 gap-1 2xl:grid-cols-3"',
    );
    expect(initialHtml).toMatch(
      /data-speed-preset="beat-freeze-hit"[^>]*class="[^"]*whitespace-nowrap[^"]*"/,
    );
    expect(initialHtml).not.toMatch(
      /data-speed-preset="beat-freeze-hit"[^>]*class="[^"]*truncate[^"]*"/,
    );
    expect(initialHtml).toContain("フレームブレンド");
    expect(initialHtml).toContain("オプティカルフロー");
    // Issue #389: フレーム補間方式の3ボタンが途中改行・上下クリップされない flex-wrap + whitespace-nowrap 構成
    expect(initialHtml).toMatch(
      /data-testid="speed-ramp-interpolation"[^>]*class="[^"]*flex flex-wrap[^"]*"/,
    );
    for (const mode of ["nearest", "frame_blend", "optical_flow"]) {
      expect(initialHtml).toMatch(
        new RegExp(`data-interpolation-mode="${mode}"[^>]*class="[^"]*whitespace-nowrap[^"]*"`),
      );
      expect(initialHtml).not.toMatch(
        new RegExp(`data-interpolation-mode="${mode}"[^>]*class="[^"]*h-\\[22px\\][^"]*"`),
      );
    }

    // 1) 「早送り→等速」プリセットを選択 -> 5.00s より短縮された実再生長が表示される
    getActions(2500).selectPreset("montage-jump-in");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(currentConfig.points).toHaveLength(3);
    const montageDurationMs = computeRetimedDurationMs(currentConfig, sourceDurationMs);
    expect(montageDurationMs).toBeLessThan(sourceDurationMs);

    const afterPresetHtml = renderPanel(2500);
    expect(afterPresetHtml).toContain(formatDurationSeconds(montageDurationMs));
    expect(afterPresetHtml).toContain('data-speed-point-id="sp_montage_0"');
    expect(afterPresetHtml).toContain('data-testid="speed-ramp-points-list"');

    // 2) 再生位置 2500ms に速度点を追加し 0.5x に調整 -> 再生長が伸びる
    const addedPoint = getActions(2500).addPointAtPlayhead(0.5, "smooth");
    expect(currentConfig.points).toHaveLength(4);
    expect(addedPoint.sourceTimeMs).toBe(2500);
    expect(addedPoint.speed).toBe(0.5);
    const afterSlowPointMs = computeRetimedDurationMs(currentConfig, sourceDurationMs);
    expect(afterSlowPointMs).toBeGreaterThan(montageDurationMs);

    // 3) 逆再生 ON & オプティカルフローへ切替
    getActions(2500).toggleReverse();
    getActions(2500).setInterpolation("optical_flow");
    expect(currentConfig.reverse).toBe(true);
    expect(currentConfig.interpolation).toBe("optical_flow");

    // 4) 再生位置 2500ms に 1000ms のフリーズフレームを挿入 -> 出力長が厳密に +1000ms 増加
    getActions(2500).insertFreezeAtPlayhead(1000);
    expect(currentConfig.freezes).toHaveLength(1);
    const finalRetimedMs = computeRetimedDurationMs(currentConfig, sourceDurationMs);
    expect(finalRetimedMs).toBeCloseTo(afterSlowPointMs + 1000, 3);

    const updatedHtml = renderPanel(2500);
    expect(updatedHtml).toContain(formatDurationSeconds(finalRetimedMs));
    expect(updatedHtml).toContain('data-testid="speed-ramp-reverse-toggle" aria-pressed="true"');
    expect(updatedHtml).toContain('data-interpolation-mode="optical_flow" aria-pressed="true"');
    expect(updatedHtml).toContain('data-testid="speed-ramp-freezes-list"');
    expect(updatedHtml).toContain(`data-freeze-zone-id="${currentConfig.freezes[0].id}"`);
    expect(updatedHtml).toContain(`data-speed-point-id="${addedPoint.id}"`);

    // SVG 座標逆変換も対数軸で整合（1.0x 基準線の Y 座標から 1.0x が復元される）
    const geom = generateSpeedRampCurveSvgPath(currentConfig, sourceDurationMs);
    const invertedUnity = svgPointToSpeedRamp(geom.viewport.padLeft, geom.baselineY, geom.viewport);
    expect(invertedUnity.speed).toBeCloseTo(1.0, 2);

    // 5) 適用ボタンコールバックでクリップ ID・正規化設定・実再生長が渡される
    const appliedMs = getActions(2500).apply();
    expect(appliedMs).toBeCloseTo(finalRetimedMs, 4);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(clipId, currentConfig, finalRetimedMs);
    expect(changeHistory).toHaveLength(5);
  });

  it("シナリオ 4 (Issue #359): 10秒以上・1分以上のクリップでもスピードランプ見出しが途中改行されず、尺変化の矢印も単一記号「→」で分断されない", () => {
    for (const longDurationMs of [12_000, 125_000]) {
      const html = renderToStaticMarkup(
        createElement(SpeedRampPanel, {
          clipId: `clip_long_${longDurationMs}`,
          sourceDurationMs: longDurationMs,
          playheadOffsetMs: 3_000,
          config: applySpeedRampPreset("montage-jump-in", longDurationMs),
          onChange: () => {},
        }),
      );

      expect(html).toContain('data-testid="speed-ramp-header"');
      expect(html).toMatch(/data-testid="speed-ramp-header"[^>]*class="[^"]*flex-wrap[^"]*"/);
      expect(html).toMatch(
        /data-testid="speed-ramp-title"[^>]*class="[^"]*whitespace-nowrap[^"]*"[^>]*>スピードランプ<\/span>/,
      );
      expect(html).toMatch(
        /data-testid="speed-ramp-duration-readout"[^>]*class="[^"]*whitespace-nowrap[^"]*"/,
      );
      expect(html).toMatch(
        /data-testid="speed-ramp-duration-arrow"[^>]*class="[^"]*whitespace-nowrap[^"]*"[^>]*>→<\/span>/,
      );
      expect(html).not.toContain("-&gt;");
      expect(html).not.toContain("スピードランプ / リタイム");
    }
  });
});
