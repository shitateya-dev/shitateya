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
    expect(getParticleStoreState().lastError).toBeNull();
  });

  it("全スライダー・名前欄の連続変更が 1 件の Undo にまとまり、無変化操作は履歴を増やさず、途中 tick や先行操作の遅延失敗・reject・undo 競合でも最新状態を壊さない（Issue #604）", async () => {
    const layer = particleStoreActions.addPreset("rain", "behind", 0, 3000);

    // 無変化クリック（begin -> end without change）および正規化後無変化は履歴を増やさない
    particleStoreActions.reset();
    const base = particleStoreActions.addPreset("rain", "behind", 0, 3000);
    // base 追加分の 1 件を基準として確認するため undo で 0 にはせず、残回数ではなく undo 戻り値で検証
    particleStoreActions.hydrateFromTimeline([particleLayerSpecToDto(base)], "proj-604");
    expect(getParticleStoreState().canUndo).toBe(false);
    particleStoreActions.beginHistoryGesture(`density:${base.id}`);
    particleStoreActions.endHistoryGesture(`density:${base.id}`);
    expect(getParticleStoreState().canUndo).toBe(false);
    particleStoreActions.updateLayer(base.id, (prev) => ({ ...prev, name: `${prev.name}   ` }));
    expect(getParticleStoreState().canUndo).toBe(false);

    // 1. ドラッグ＆キーボード連続変更（angle / wind / density / size / speed / name）はそれぞれ 1 件の Undo
    const controls: Array<{
      key: string;
      steps: Array<(prev: ParticleLayerSpec) => ParticleLayerSpec>;
      assertReverted: (p: ParticleLayerSpec) => void;
    }> = [
      {
        key: `angle:${base.id}`,
        steps: [
          (p) => ({ ...p, angleDeg: 20 }),
          (p) => ({ ...p, angleDeg: 35 }),
          (p) => ({ ...p, angleDeg: 45 }),
        ],
        assertReverted: (p) => expect(p.angleDeg).toBe(base.angleDeg),
      },
      {
        key: `wind:${base.id}`,
        steps: [(p) => ({ ...p, windSpeed: 0.4 }), (p) => ({ ...p, windSpeed: 0.9 })],
        assertReverted: (p) => expect(p.windSpeed).toBe(base.windSpeed),
      },
      {
        key: `density:${base.id}`,
        steps: [
          (p) => ({ ...p, density: 100 }),
          (p) => ({ ...p, density: 110 }),
          (p) => ({ ...p, density: 120 }),
        ],
        assertReverted: (p) => expect(p.density).toBe(base.density),
      },
      {
        key: `size:${base.id}`,
        steps: [(p) => ({ ...p, sizePx: 22 }), (p) => ({ ...p, sizePx: 30 })],
        assertReverted: (p) => expect(p.sizePx).toBe(base.sizePx),
      },
      {
        key: `speed:${base.id}`,
        steps: [(p) => ({ ...p, speed: 1.8 }), (p) => ({ ...p, speed: 2.5 })],
        assertReverted: (p) => expect(p.speed).toBe(base.speed),
      },
      {
        key: `name:${base.id}`,
        steps: [(p) => ({ ...p, name: "豪" }), (p) => ({ ...p, name: "豪雨" })],
        assertReverted: (p) => expect(p.name).toBe(base.name),
      },
    ];

    for (const ctrl of controls) {
      // Simulate keyboard sequence (no onPointerDown, only gestureKey + endHistoryGesture)
      for (const step of ctrl.steps) {
        particleStoreActions.updateLayer(base.id, step, { gestureKey: ctrl.key });
      }
      particleStoreActions.endHistoryGesture(ctrl.key);
    }

    // Reverse order: exactly 1 Undo per control restores the exact initial value
    for (const ctrl of [...controls].reverse()) {
      expect(particleStoreActions.undo()).toBe(true);
      ctrl.assertReverted(getParticleStoreState().particleLayers[0]);
    }
    expect(getParticleStoreState().canUndo).toBe(false);

    // 2. 先行操作 A の遅延失敗（false / reject）が後続操作 B の状態と履歴を壊さない
    const resolvers: Array<(ok: boolean) => void> = [];
    const rejectors: Array<(err: Error) => void> = [];
    particleStoreActions.setIpcBridge({
      upsertParticleLayer: () =>
        new Promise<boolean>((resolve, reject) => {
          resolvers.push(resolve);
          rejectors.push(reject);
        }),
    });

    particleStoreActions.updateLayer(base.id, (p) => ({ ...p, density: 200 })); // call 0 (A)
    particleStoreActions.updateLayer(base.id, (p) => ({ ...p, density: 300 })); // call 1 (B)
    // A fails late -> B must remain intact, error notice shown
    resolvers[0](false);
    await Promise.resolve();
    expect(getParticleStoreState().particleLayers[0].density).toBe(300);
    expect(getParticleStoreState().lastError).toBeTruthy();

    // B succeeds -> clears lastError
    resolvers[1](true);
    await Promise.resolve();
    expect(getParticleStoreState().lastError).toBeNull();

    // 3. ドラッグ末尾 tick のみが失敗しても、ジェスチャー開始前へ戻す Undo が失われない
    particleStoreActions.updateLayer(base.id, (p) => ({ ...p, angleDeg: 25 }), {
      gestureKey: `angle:${base.id}`,
    }); // call 2 (first tick -> pushed opId)
    particleStoreActions.updateLayer(base.id, (p) => ({ ...p, angleDeg: 40 }), {
      gestureKey: `angle:${base.id}`,
    }); // call 3 (final tick -> fails)
    rejectors[3](new Error("network down"));
    await Promise.resolve();
    await Promise.resolve();
    // Final tick rolled back to tick 1 (25), NOT lost; error recorded; Undo still returns to pre-drag angle
    expect(getParticleStoreState().particleLayers[0].angleDeg).toBe(25);
    expect(getParticleStoreState().lastError).toBeTruthy();
    // Stale earlier success (call 2) must NOT clear newer error from call 3
    resolvers[2](true);
    await Promise.resolve();
    expect(getParticleStoreState().lastError).toBeTruthy();

    particleStoreActions.clearLastError();
    expect(getParticleStoreState().lastError).toBeNull();
    // Undo closes active gesture and returns to base angle (ignoring stale failures)
    expect(particleStoreActions.undo()).toBe(true);
    expect(getParticleStoreState().particleLayers[0].angleDeg).toBe(base.angleDeg);

    // 4. undo() 自身の IPC reject でも未処理にならず lastError へ表示される
    const undoRejectIdx = rejectors.length - 1;
    rejectors[undoRejectIdx](new Error("undo sync failed"));
    await Promise.resolve();
    await Promise.resolve();
    expect(getParticleStoreState().lastError).toBeTruthy();

    // 4b. 複数層を戻す undo() で 1 件目が失敗し同世代の 2 件目が成功しても lastError が消えない（部分失敗保護）
    particleStoreActions.setIpcBridge(null);
    particleStoreActions.hydrateFromTimeline([particleLayerSpecToDto(base)], "proj-multi");
    const extra = particleStoreActions.addPreset("confetti", "front", 500, 3000);
    const multiResolvers: Array<(ok: boolean) => void> = [];
    particleStoreActions.setIpcBridge({
      removeParticleLayer: () =>
        new Promise<boolean>((resolve) => {
          multiResolvers.push(resolve);
        }),
      upsertParticleLayer: () =>
        new Promise<boolean>((resolve) => {
          multiResolvers.push(resolve);
        }),
    });
    expect(extra.id).toBeTruthy();
    expect(particleStoreActions.undo()).toBe(true);
    expect(multiResolvers.length).toBeGreaterThanOrEqual(2);
    multiResolvers[0](false);
    await Promise.resolve();
    expect(getParticleStoreState().lastError).toBeTruthy();
    multiResolvers[1](true);
    await Promise.resolve();
    expect(getParticleStoreState().lastError).toBeTruthy();

    // 5. プロジェクト切替後・reset() 後（null->null）・同プロジェクト再訪（A->B->A）の遅延失敗は新セッションを汚さない
    let staleFail: ((ok: boolean) => void) | null = null;
    particleStoreActions.setIpcBridge({
      upsertParticleLayer: () =>
        new Promise<boolean>((resolve) => {
          staleFail = resolve;
        }),
    });
    particleStoreActions.updateLayer(base.id, (p) => ({ ...p, density: 400 }));
    particleStoreActions.hydrateFromTimeline([], "proj-new");
    expect(getParticleStoreState().lastError).toBeNull();
    if (staleFail) {
      (staleFail as (ok: boolean) => void)(false);
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(getParticleStoreState().particleLayers).toEqual([]);
    expect(getParticleStoreState().lastError).toBeNull();

    // null -> reset() -> null での旧世代失敗遮断
    let nullStaleFail: ((ok: boolean) => void) | null = null;
    particleStoreActions.reset();
    particleStoreActions.setIpcBridge({
      upsertParticleLayer: () =>
        new Promise<boolean>((resolve) => {
          nullStaleFail = resolve;
        }),
    });
    particleStoreActions.addPreset("rain", "behind", 0, 3000);
    particleStoreActions.reset();
    expect(getParticleStoreState().lastError).toBeNull();
    if (nullStaleFail) {
      (nullStaleFail as (ok: boolean) => void)(false);
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(getParticleStoreState().lastError).toBeNull();

    // proj-A -> proj-B -> proj-A 再訪での旧世代失敗遮断
    let revisitStaleFail: ((ok: boolean) => void) | null = null;
    particleStoreActions.setIpcBridge({
      upsertParticleLayer: () =>
        new Promise<boolean>((resolve) => {
          revisitStaleFail = resolve;
        }),
    });
    particleStoreActions.hydrateFromTimeline([particleLayerSpecToDto(base)], "proj-A");
    particleStoreActions.updateLayer(base.id, (p) => ({ ...p, density: 500 }));
    particleStoreActions.hydrateFromTimeline([], "proj-B");
    particleStoreActions.hydrateFromTimeline([particleLayerSpecToDto(base)], "proj-A");
    if (revisitStaleFail) {
      (revisitStaleFail as (ok: boolean) => void)(false);
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(getParticleStoreState().lastError).toBeNull();

    // パネル上に途中区間の 3 見出しが表示される（SSR）
    particleStoreActions.setIpcBridge(null);
    particleStoreActions.hydrateFromTimeline([particleLayerSpecToDto(layer)], "proj-ssr");
    const added = getParticleStoreState().particleLayers[0];
    particleStoreActions.addDensityOverride(added.id);
    const panelHtml = renderToStaticMarkup(
      createElement(ParticleLayerPanel, { studio: createStudioStub(1500) }),
    );
    expect(panelHtml).toContain("開始 (ms)");
    expect(panelHtml).toContain("終了 (ms)");
    expect(panelHtml).toContain("粒数");
    expect(panelHtml).not.toContain("dark:hover:text-rose-400");
    expect(panelHtml).not.toContain("dark:text-rose-300");
  });
});
