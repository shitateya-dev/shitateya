import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import { AudioSpatialPitchPanel } from "../features/audio/AudioSpatialPitchPanel";
import {
  applyBackendReverbPresetToChain,
  applyInteractiveEchoEdit,
  applyInteractivePitchEdit,
  applyInteractiveReverbEdit,
  buildPanSweepAutomationLane,
  createDefaultFairlightChain,
  evaluatePanAutomationAt,
} from "../features/audio/audioDspTypes";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import {
  clipDspToFairlightRackState,
  createDefaultFairlightCrossfade,
  fairlightStateToClipAudioMixPatch,
  serializeClipAudioDspSnapshot,
  serializeSetClipAudioMixPayload,
  syncClipAudioDspViaClient,
} from "../features/audio/fairlightBackendBridge";
import {
  fairlightStudioActions,
  getFairlightStudioSession,
} from "../features/audio/fairlightStudioStore";
import type { ClipAudioDspSpecDto_Serialize } from "../generated/bindings";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

describe("Fairlight 音声スタジオ 空間リバーブ・ピンポンエコー・音程・左右定位 双方向GUIシナリオ (Issue #352)", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    (globalThis as { window?: unknown }).window = {
      localStorage: createMemoryStorage(),
      location: { search: "" },
    };
    fairlightStudioActions.resetForTesting();
  });

  afterEach(() => {
    fairlightStudioActions.resetForTesting();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("シナリオ 1 (GUI → バックエンド同期): 空間リバーブ(ホール)・ピンポンエコー(250ms)・音程(+7半音)・左右定位スイープ(-1→+1)を操作すると厳密な型付き SetClipAudioMixInput で永続化される", async () => {
    const client = createBrowserStudioClient();
    const setClipAudioMixSpy = vi.spyOn(client, "setClipAudioMix");

    const project = await client.createProject({
      name: "Fairlight_Spatial_GUI_352",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/narration_take.wav"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 8_000 }],
      placementMode: "append",
    });

    const clip = timeline.tracks.find((t) => t.id === "a_ambient")?.clips[0];
    expect(clip).toBeDefined();
    if (!clip) throw new Error("Expected audio clip");

    // 1. 初期フラット状態から GUI 操作で ホール残響・ピンポンエコー(250ms)・+7半音・左→右スイープを順に適用
    let chain = clipDspToFairlightRackState(clip.audioDsp, clip.durationMs).chain;
    expect(chain.spatial.reverb.enabled).toBe(false);
    expect(chain.spatial.delay.enabled).toBe(false);
    expect(chain.pitchTime.enabled).toBe(false);
    expect(chain.panAutomation.enabled).toBe(false);

    chain = applyBackendReverbPresetToChain(chain, "hall");
    chain = applyInteractiveReverbEdit(chain, {
      wetMix: 0.42,
      decaySec: 2.8,
      damping: 0.35,
      preDelayMs: 24,
    });
    chain = applyInteractiveEchoEdit(chain, {
      delayMs: 250,
      feedback: 0.45,
      wetMix: 0.35,
      pingPong: true,
    });
    chain = applyInteractivePitchEdit(chain, 7);
    chain = {
      ...chain,
      panAutomation: buildPanSweepAutomationLane("left_to_right", clip.durationMs),
    };

    const payload = fairlightStateToClipAudioMixPatch(
      { chain, crossfade: createDefaultFairlightCrossfade() },
      { enabled: false, points: [] },
      { projectId: project.id, clip },
    );

    expect(payload.reverb).toEqual({
      enabled: true,
      preset: "hall",
      wetMix: 0.42,
      decaySec: 2.8,
      damping: 0.35,
      preDelayMs: 24,
    });
    expect(payload.echo).toEqual({
      enabled: true,
      delayMs: 250,
      feedback: 0.45,
      wetMix: 0.35,
      pingPong: true,
    });
    expect(payload.pitchSemitones).toBe(7);
    expect(payload.panKeyframes).toEqual([
      { offsetMs: 0, pan: -1, easing: "smooth" },
      { offsetMs: 8_000, pan: 1, easing: "smooth" },
    ]);

    // 2. studioClient.setClipAudioMix 経由で永続化し、再取得したクリップへ完全保存されること
    const updatedTimeline = await syncClipAudioDspViaClient(client, payload);
    expect(setClipAudioMixSpy).toHaveBeenCalledTimes(1);
    expect(setClipAudioMixSpy).toHaveBeenCalledWith(payload);
    expect(updatedTimeline).not.toBeNull();

    const reloaded = await client.getTimeline(project.id);
    const persistedClip = reloaded.tracks.find((t) => t.id === "a_ambient")?.clips[0];
    expect(persistedClip?.audioDsp?.reverb).toEqual(payload.reverb);
    expect(persistedClip?.audioDsp?.echo).toEqual(payload.echo);
    expect(persistedClip?.audioDsp?.pitchSemitones).toBe(7);
    expect(persistedClip?.audioDsp?.panKeyframes).toEqual(payload.panKeyframes);

    // 3. 正規化スナップショットキーが一致し、双方向同期ループが起きないことを保証
    expect(persistedClip).toBeDefined();
    if (persistedClip) {
      expect(serializeClipAudioDspSnapshot(persistedClip)).toBe(
        serializeSetClipAudioMixPayload(payload, clip.durationMs),
      );
    }

    // 4. 音程を原音 0・定位をクリア・リバーブ/エコーを無効にすると解除状態も確実に永続化される
    let clearedChain = applyInteractivePitchEdit(chain, 0);
    clearedChain = applyInteractiveReverbEdit(clearedChain, { enabled: false });
    clearedChain = applyInteractiveEchoEdit(clearedChain, { enabled: false });
    clearedChain = {
      ...clearedChain,
      panAutomation: buildPanSweepAutomationLane("clear", clip.durationMs),
    };
    const clearPayload = fairlightStateToClipAudioMixPatch(
      { chain: clearedChain, crossfade: createDefaultFairlightCrossfade() },
      { enabled: false, points: [] },
      { projectId: project.id, clip },
    );
    expect(clearPayload.reverb?.enabled).toBe(false);
    expect(clearPayload.echo?.enabled).toBe(false);
    expect(clearPayload.pitchSemitones).toBe(0);
    expect(clearPayload.panKeyframes).toEqual([]);

    await syncClipAudioDspViaClient(client, clearPayload);
    const afterClear = await client.getTimeline(project.id);
    const clearedClip = afterClear.tracks.find((t) => t.id === "a_ambient")?.clips[0];
    expect(clearedClip?.audioDsp?.reverb?.enabled).toBe(false);
    expect(clearedClip?.audioDsp?.echo?.enabled).toBe(false);
    expect(clearedClip?.audioDsp?.pitchSemitones).toBe(0);
    expect(clearedClip?.audioDsp?.panKeyframes).toEqual([]);
  });

  it("シナリオ 2 (バックエンド / AI エージェント → GUI 復元): MCP で設定されたリバーブ・ピンポンエコー・音程・パン変化点を含む作品を開くと全UIとSVGカーブへ正確に反映され同期ループがゼロになる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Agent_Spatial_Hydration_352",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/cinema_bgm.wav"],
    });
    const initialTimeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 10_000 }],
      placementMode: "append",
    });
    const clip = initialTimeline.tracks.find((t) => t.id === "a_bgm")?.clips[0];
    expect(clip).toBeDefined();
    if (!clip) throw new Error("Expected BGM clip");

    const agentSpatialDsp: ClipAudioDspSpecDto_Serialize = {
      volumeKeyframes: [],
      eq: { enabled: false, lowCutHz: null, lowGainDb: 0, midGainDb: 0, highGainDb: 0 },
      compressor: {
        enabled: false,
        thresholdDb: -18,
        ratio: 4,
        attackMs: 10,
        releaseMs: 120,
        makeupGainDb: 0,
      },
      noiseReduction: { enabled: false, strength: 0.5, floorDb: -40 },
      reverb: {
        enabled: true,
        preset: "plate",
        wetMix: 0.55,
        decaySec: 1.9,
        damping: 0.28,
        preDelayMs: 14,
      },
      echo: {
        enabled: true,
        delayMs: 360,
        feedback: 0.52,
        wetMix: 0.4,
        pingPong: true,
      },
      panKeyframes: [
        { offsetMs: 0, pan: -0.9, easing: "smooth" },
        { offsetMs: 5_000, pan: 0.9, easing: "smooth" },
        { offsetMs: 10_000, pan: 0, easing: "linear" },
      ],
      pitchSemitones: -4.5,
      crossfadeInMs: 0,
      crossfadeOutMs: 0,
    };

    const agentTimeline = await syncClipAudioDspViaClient(client, {
      projectId: project.id,
      clipId: clip.id,
      audioGainDb: 0,
      fadeInMs: 0,
      fadeOutMs: 0,
      ...agentSpatialDsp,
    });
    const agentClip = agentTimeline?.tracks.find((t) => t.id === "a_bgm")?.clips[0];
    expect(agentClip).toBeDefined();
    if (!agentClip) throw new Error("Expected agent-edited clip");

    // 1. ハイドレーション結果をストアへ保存し、localStorage 往復も含めてロスレス復元を確認
    const hydrated = clipDspToFairlightRackState(agentClip.audioDsp, agentClip.durationMs, {
      clipAudioGainDb: agentClip.audioGainDb,
    });
    expect(hydrated.chain.spatial.reverb.enabled).toBe(true);
    expect(hydrated.chain.spatial.reverb.backendPreset).toBe("plate");
    expect(hydrated.chain.spatial.reverb.wetMix).toBeCloseTo(0.55, 3);
    expect(hydrated.chain.spatial.reverb.decaySec).toBeCloseTo(1.9, 2);
    expect(hydrated.chain.spatial.reverb.damping).toBeCloseTo(0.28, 3);
    expect(hydrated.chain.spatial.reverb.preDelayMs).toBe(14);
    expect(hydrated.chain.spatial.delay.enabled).toBe(true);
    expect(hydrated.chain.spatial.delay.delayMs).toBe(360);
    expect(hydrated.chain.spatial.delay.feedback).toBeCloseTo(0.52, 3);
    expect(hydrated.chain.spatial.delay.wetMix).toBeCloseTo(0.4, 3);
    expect(hydrated.chain.spatial.delay.pingPong).toBe(true);
    expect(hydrated.chain.pitchTime.enabled).toBe(true);
    expect(hydrated.chain.pitchTime.pitchSemitones).toBe(-4.5);
    expect(hydrated.chain.panAutomation.enabled).toBe(true);
    expect(hydrated.chain.panAutomation.points).toEqual([
      { timeMs: 0, value: -0.9, easing: "smooth" },
      { timeMs: 5_000, value: 0.9, easing: "smooth" },
      { timeMs: 10_000, value: 0, easing: "linear" },
    ]);

    const targetId = `clip:${agentClip.id}`;
    fairlightStudioActions.hydrateTargetFromClipDsp(project.id, targetId, hydrated);
    fairlightStudioActions.reloadFromStorageForTesting();
    const session = getFairlightStudioSession(project.id);

    // 2. 復元後のチェーンから再生成したペイロードの正規化キーがバックエンドと完全一致（フィードバックループ0保証）
    const roundTrip = fairlightStateToClipAudioMixPatch(
      {
        chain: session.audioChainsByTarget[targetId],
        crossfade: session.clipCrossfadeByTarget[targetId],
      },
      session.volumeAutomationByTarget[targetId],
      { projectId: project.id, clip: agentClip },
    );
    expect(serializeSetClipAudioMixPayload(roundTrip, agentClip.durationMs)).toBe(
      serializeClipAudioDspSnapshot(agentClip),
    );

    // 3. AudioSpatialPitchPanel の実描画に全パラメータ・バッジ・SVG変化点・純日本語ラベルが反映される
    const panelHtml = renderToStaticMarkup(
      createElement(AudioSpatialPitchPanel, {
        chain: session.audioChainsByTarget[targetId],
        durationMs: agentClip.durationMs,
        defaultOpen: true,
        onChangeChain: () => {},
      }),
    );

    expect(panelHtml).toContain('data-testid="audio-spatial-pitch-panel"');
    expect(panelHtml).toContain('data-reverb-enabled="true"');
    expect(panelHtml).toContain('data-reverb-preset="plate"');
    expect(panelHtml).toContain('data-echo-enabled="true"');
    expect(panelHtml).toContain('data-echo-pingpong="true"');
    expect(panelHtml).toContain('data-pitch-semitones="-4.5"');
    expect(panelHtml).toContain('data-pan-enabled="true"');
    expect(panelHtml).toContain("残響: プレート");
    expect(panelHtml).toContain("エコー・ピンポン 360ms");
    expect(panelHtml).toContain("-4.5 半音");
    expect(panelHtml).toContain("ピンポン反響: 有効");
    expect(panelHtml).toContain('data-testid="spatial-pan-svg-point-0"');
    expect(panelHtml).toContain('data-testid="spatial-pan-svg-point-1"');
    expect(panelHtml).toContain('data-testid="spatial-pan-svg-point-2"');
    expect(panelHtml).toContain('data-testid="spatial-pan-kf-row-2"');
  });

  it("シナリオ 3 (既定折りたたみ <details> とスライダー自動有効化): 初期状態は折りたたまれて画面を圧迫せず、無効状態からのスライダー操作で各エフェクトが即座に自動有効化される", () => {
    const client = createBrowserStudioClient();
    const flatChain = clipDspToFairlightRackState(undefined, 6_000).chain;

    // 1. FairlightRackPanel / App 初期描画では <details> が既定で閉じている (open=false)
    const rackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: flatChain,
        durationMs: 6_000,
      }),
    );
    expect(rackHtml).toContain('data-testid="audio-spatial-pitch-panel"');
    expect(rackHtml).toContain('data-panel-open="false"');
    expect(rackHtml).toContain("空間リバーブ・エコー・音程・左右定位");
    expect(rackHtml).toContain("待機中（作品へ自動同期）");

    const appAudioHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(appAudioHtml).toContain('data-testid="audio-spatial-pitch-panel"');
    expect(appAudioHtml).toContain('data-panel-open="false"');

    // 2. 無効状態からのスライダー・トグル操作で各サブエフェクトが自動有効化される（デッドスライダーゼロ保証）
    const base = createDefaultFairlightChain();
    expect(base.spatial.reverb.enabled).toBe(false);
    expect(base.spatial.delay.enabled).toBe(false);
    expect(base.pitchTime.enabled).toBe(false);

    const afterReverbSlide = applyInteractiveReverbEdit(base, { wetMix: 0.45 });
    expect(afterReverbSlide.spatial.reverb.enabled).toBe(true);
    expect(afterReverbSlide.spatial.reverb.wetMix).toBeCloseTo(0.45, 3);

    const afterEchoSlide = applyInteractiveEchoEdit(base, { delayMs: 320 });
    expect(afterEchoSlide.spatial.delay.enabled).toBe(true);
    expect(afterEchoSlide.spatial.delay.delayMs).toBe(320);

    const afterPingPongToggle = applyInteractiveEchoEdit(base, { pingPong: true });
    expect(afterPingPongToggle.spatial.delay.enabled).toBe(true);
    expect(afterPingPongToggle.spatial.delay.pingPong).toBe(true);

    const afterPitchSlide = applyInteractivePitchEdit(base, 7.0);
    expect(afterPitchSlide.pitchTime.enabled).toBe(true);
    expect(afterPitchSlide.pitchTime.pitchSemitones).toBe(7);

    // 3. 左右定位スイーププリセットの補間カーブ計算が左(-1)→中央(0)→右(+1)へ滑らかに変化すること
    const l2r = buildPanSweepAutomationLane("left_to_right", 6_000);
    expect(l2r.enabled).toBe(true);
    expect(evaluatePanAutomationAt(l2r.points, 0)).toBeCloseTo(-1, 3);
    expect(evaluatePanAutomationAt(l2r.points, 3_000)).toBeCloseTo(0, 3);
    expect(evaluatePanAutomationAt(l2r.points, 6_000)).toBeCloseTo(1, 3);

    const sway = buildPanSweepAutomationLane("lr_sway", 8_000);
    expect(sway.enabled).toBe(true);
    expect(sway.points).toHaveLength(5);
    expect(evaluatePanAutomationAt(sway.points, 0)).toBeCloseTo(-0.8, 3);
    expect(evaluatePanAutomationAt(sway.points, 2_000)).toBeCloseTo(0.8, 3);
    expect(evaluatePanAutomationAt(sway.points, 4_000)).toBeCloseTo(-0.8, 3);
  });
});
