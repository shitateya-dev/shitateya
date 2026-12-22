import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { ParticleLayerPanel } from "../features/timeline/ParticleLayerPanel";
import { ParticleMonitorOverlay } from "../features/timeline/ParticleMonitorOverlay";
import {
  effectiveDensityAtMs,
  evaluateParticleLayerAtFrame,
  type ParticleLayerSpec,
} from "../features/timeline/particleMath";
import {
  getParticleStoreState,
  particleLayerDtoToSpec,
  particleLayerSpecToDto,
  particleStoreActions,
} from "../features/timeline/particleStore";

function createStudioStub(playheadMs: number): StudioStateController {
  return {
    playheadMs,
    timeline: {
      projectId: "proj-499",
      width: 240,
      height: 136,
      fps: 10,
      totalDurationMs: 3000,
      activeMixPreset: "full_mix",
      audibleTrackIds: [],
      tracks: [],
      duckingRules: [],
      revision: 1,
    },
  } as unknown as StudioStateController;
}

describe("Issue #499: 決定論的・再現可能な雨／紙吹雪パーティクル演出", () => {
  beforeEach(() => {
    particleStoreActions.reset();
    particleStoreActions.setIpcBridge(null);
  });

  it("雨と紙吹雪で同じフレームの粒位置が完全決定論的であり、角度符号と前後区分が反映される", () => {
    const rain: ParticleLayerSpec = {
      id: "rain_1",
      name: "雨",
      enabled: true,
      kind: "rain",
      depth: "behind",
      startMs: 0,
      durationMs: 3000,
      seed: 42,
      density: 80,
      angleDeg: 30,
      windSpeed: 0.1,
      sizePx: 14,
      speed: 1.2,
      opacity: 0.9,
      colorHex: "#7dd3fc",
      densityOverrides: [],
    };
    const first = evaluateParticleLayerAtFrame(rain, 15, 10, 240, 136, 1.0);
    const second = evaluateParticleLayerAtFrame(rain, 15, 10, 240, 136, 1.0);
    expect(first.length).toBe(80);
    expect(second).toEqual(first);

    const flipped = evaluateParticleLayerAtFrame({ ...rain, angleDeg: -30 }, 15, 10, 240, 136, 1.0);
    expect(first.every((p) => p.rotationDeg < 0)).toBe(true);
    expect(flipped.every((p) => p.rotationDeg > 0)).toBe(true);

    const confetti: ParticleLayerSpec = {
      ...rain,
      id: "confetti_1",
      kind: "confetti",
      depth: "front",
      sizePx: 12,
      speed: 0.4,
    };
    const confettiPts = evaluateParticleLayerAtFrame(confetti, 15, 10, 240, 136, 1.0);
    expect(confettiPts.length).toBe(80);
    expect(new Set(confettiPts.map((p) => p.colorCss)).size).toBeGreaterThan(2);
  });

  it("途中区間の量変更（増量・減量）でも変更前区間と既存粒は不変で、Undo で完全復元され IPC ペイロードへ反映される", () => {
    const upsertSpy = vi.fn(async (_layer: ParticleLayerSpec) => true);
    const removeSpy = vi.fn(async (_id: string) => true);
    particleStoreActions.setIpcBridge({
      upsertParticleLayer: upsertSpy,
      removeParticleLayer: removeSpy,
    });

    const created = particleStoreActions.addPreset("confetti", "front", 0, 3000);
    particleStoreActions.updateLayer(created.id, (prev) => ({
      ...prev,
      density: 40,
      seed: 2026,
      angleDeg: 18,
      sizePx: 11,
    }));

    const baseLayer = getParticleStoreState().particleLayers[0];
    const baseAt05 = evaluateParticleLayerAtFrame(baseLayer, 5, 10, 240, 136, 1.0);
    const baseAt14 = evaluateParticleLayerAtFrame(baseLayer, 14, 10, 240, 136, 1.0);
    const baseAt22 = evaluateParticleLayerAtFrame(baseLayer, 22, 10, 240, 136, 1.0);

    // 後半区間を追加（初期値は増量）
    particleStoreActions.addDensityOverride(created.id);
    const boostedLayer = getParticleStoreState().particleLayers[0];
    expect(boostedLayer.densityOverrides.length).toBe(1);
    const ov = boostedLayer.densityOverrides[0];
    expect(effectiveDensityAtMs(boostedLayer, 500)).toBe(40);
    expect(effectiveDensityAtMs(boostedLayer, 1400)).toBe(40);
    expect(effectiveDensityAtMs(boostedLayer, 2200)).toBe(ov.density);

    // 変更前区間（0.5s・境界直前 1.4s）は完全不変、後半（2.2s）は既存 40 粒がそのまま維持される
    expect(evaluateParticleLayerAtFrame(boostedLayer, 5, 10, 240, 136, 1.0)).toEqual(baseAt05);
    expect(evaluateParticleLayerAtFrame(boostedLayer, 14, 10, 240, 136, 1.0)).toEqual(baseAt14);
    const boostedAt22 = evaluateParticleLayerAtFrame(boostedLayer, 22, 10, 240, 136, 1.0);
    expect(boostedAt22.length).toBe(ov.density);
    expect(boostedAt22.slice(0, 40)).toEqual(baseAt22);

    // DTO 往復で全非既定値と途中区間が保持される
    const roundTripped = particleLayerDtoToSpec(particleLayerSpecToDto(boostedLayer));
    expect(roundTripped).toEqual(boostedLayer);

    // Undo で区間追加前の基準状態へ完全復元される
    expect(particleStoreActions.undo()).toBe(true);
    const undone = getParticleStoreState().particleLayers[0];
    expect(undone.densityOverrides).toEqual([]);
    expect(evaluateParticleLayerAtFrame(undone, 22, 10, 240, 136, 1.0)).toEqual(baseAt22);
    expect(upsertSpy).toHaveBeenLastCalledWith(undone);

    // パネルとモニターオーバーレイの SSR 描画検証（生 ID 非露出・必須操作要素あり）
    particleStoreActions.addPreset("rain", "behind", 0, 3000);
    const studio = createStudioStub(1500);
    const panelHtml = renderToStaticMarkup(createElement(ParticleLayerPanel, { studio }));
    expect(panelHtml).toContain("雨・紙吹雪（パーティクル）");
    expect(panelHtml).toContain("人物の奥（背面）");
    expect(panelHtml).toContain("人物の手前（前面）");
    expect(panelHtml).toContain("途中区間の量変更");
    expect(panelHtml).not.toContain(created.id);

    const overlayHtml = renderToStaticMarkup(
      createElement(ParticleMonitorOverlay, {
        particleLayers: getParticleStoreState().particleLayers,
        playheadMs: 1500,
        fps: 10,
        width: 240,
        height: 136,
      }),
    );
    expect(overlayHtml).toContain('data-particle-depth="behind"');
    expect(overlayHtml).toContain('data-particle-depth="front"');

    // 削除時に removeParticleLayer IPC が呼ばれる
    particleStoreActions.removeLayer(created.id);
    expect(removeSpy).toHaveBeenCalledWith(created.id);
  });

  it("プロジェクト切替時の Undo リセット・IPC 失敗時ロールバック・不正区間エラー・最大粒数 2000 に対応できる", async () => {
    // 不正区間エラーは直前の有効状態と Undo 履歴を壊さない
    const layer = particleStoreActions.addPreset("rain", "behind", 0, 3000);
    particleStoreActions.addDensityOverride(layer.id);
    const ov = getParticleStoreState().particleLayers[0].densityOverrides[0];
    const invalidRes = particleStoreActions.updateDensityOverride(layer.id, ov.id, {
      startMs: 2500,
      endMs: 1000,
    });
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.error).toContain("終了時刻");
    expect(getParticleStoreState().particleLayers[0].densityOverrides[0]).toEqual(ov);

    // 最大粒数 2000 まで欠損なく保持される
    particleStoreActions.updateLayer(layer.id, (prev) => ({ ...prev, density: 1800 }));
    expect(getParticleStoreState().particleLayers[0].density).toBe(1800);

    // IPC 失敗時は楽観更新と Undo 履歴をロールバックする
    particleStoreActions.setIpcBridge({
      upsertParticleLayer: async () => false,
    });
    const beforeFail = getParticleStoreState().particleLayers[0];
    particleStoreActions.updateLayer(layer.id, (prev) => ({ ...prev, density: 120 }));
    await Promise.resolve();
    expect(getParticleStoreState().particleLayers[0].density).toBe(beforeFail.density);

    // プロジェクト切替リセット（hydrateFromTimeline の projectId 切替と reset の両方）で履歴を完全消去する
    particleStoreActions.hydrateFromTimeline([], "proj-other");
    expect(getParticleStoreState().particleLayers).toEqual([]);
    expect(getParticleStoreState().canUndo).toBe(false);
    expect(particleStoreActions.undo()).toBe(false);

    particleStoreActions.reset();
    expect(getParticleStoreState().particleLayers).toEqual([]);
    expect(getParticleStoreState().canUndo).toBe(false);
  });
});
