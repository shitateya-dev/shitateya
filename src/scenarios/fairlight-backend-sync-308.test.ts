import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, resolveAudioStudioTargets } from "../App";
import { createBrowserStudioClient, type ExtendedStudioClient } from "../app/studioClient";
import { AudioAutomationEnvelopePanel } from "../features/audio/AudioAutomationEnvelopePanel";
import { AudioSpectrumPhasePanel } from "../features/audio/AudioSpectrumPhasePanel";
import {
  DEFAULT_AUDIO_AUTOMATION_DURATION_MS,
  evaluateAutomationGainDb,
  generateAutoDuckingCurve,
} from "../features/audio/audioAutomationEngine";
import {
  applyInteractiveEqBandEdit,
  BUTTERWORTH_Q,
  createDefaultFairlightChain,
  updateEqBandInChain,
} from "../features/audio/audioDspTypes";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import {
  clipDspToFairlightRackState,
  fairlightStateToClipAudioMixPatch,
  normalizeCrossfadeForDuration,
  resolveBoundBackendAudioClip,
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

describe("Fairlight 音声スタジオ ↔ バックエンド Clip Audio DSP 双方向ライブ同期シナリオ (Issue #308)", () => {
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

  it("シナリオ 1 (GUI → バックエンド同期): 3バンドEQ・低域カット・コンプレッサー・ノイズ除去・等電力クロスフェード・自動ダッキングを編集すると厳密な型付きペイロードで setClipAudioMix が呼ばれ作品へ永続化される", async () => {
    const client = createBrowserStudioClient();
    const setClipAudioMixSpy = vi.spyOn(client, "setClipAudioMix");

    const project = await client.createProject({
      name: "Fairlight_Backend_Sync_308",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/BGM.wav", "/media/narration.wav"],
    });
    const bgmAsset = added.addedAssets[0];
    const voiceAsset = added.addedAssets[1];

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: bgmAsset.id, durationMs: 12_000 }],
      placementMode: "append",
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: voiceAsset.id, durationMs: 4_000 }],
      placementMode: "append",
    });

    const bgmClip = timeline.tracks.find((t) => t.id === "a_bgm")?.clips[0];
    expect(bgmClip).toBeDefined();
    if (!bgmClip) throw new Error("BGM clip missing");

    // 1. ターゲット一覧にクリップが自動列挙され、未選択時でも先頭音声クリップ BGM.wav に自動バインドされる
    const targets = resolveAudioStudioTargets(timeline, null, null, added.addedAssets);
    expect(targets[0].id).toBe(`clip:${bgmClip.id}`);
    expect(targets[0].label).toContain("BGM.wav");
    const bound = resolveBoundBackendAudioClip(timeline, null, null, null, added.addedAssets);
    expect(bound?.clip.id).toBe(bgmClip.id);
    expect(bound?.displayName).toBe("BGM.wav");

    // 2. Fairlight GUI 上で 3バンドEQ + 低域カット HPF + コンプレッサー + ノイズ除去 + 出力トリムを調整
    let chain = createDefaultFairlightChain();
    chain = updateEqBandInChain(chain, 0, {
      enabled: true,
      filterType: "high_pass",
      frequencyHz: 95,
      q: BUTTERWORTH_Q,
    });
    chain = updateEqBandInChain(chain, 1, { enabled: true, gainDb: -3.5 });
    chain = updateEqBandInChain(chain, 3, { enabled: true, gainDb: 2.5 });
    chain = updateEqBandInChain(chain, 5, { enabled: true, gainDb: 4.0 });
    chain = {
      ...chain,
      outputGainDb: -1.5,
      dynamics: {
        ...chain.dynamics,
        compressor: {
          ...chain.dynamics.compressor,
          enabled: true,
          thresholdDb: -22,
          ratio: 4.5,
          attackMs: 8,
          releaseMs: 150,
          makeupGainDb: 3.0,
        },
      },
      denoise: {
        ...chain.denoise,
        enabled: true,
        reductionDb: 28.8, // 28.8 / 48 = 0.6
        noiseFloorDb: -46,
      },
    };

    // 3. 自動BGMダッキングカーブを生成し、等電力クロスフェードを設定
    const duckingPoints = generateAutoDuckingCurve(
      [{ startMs: 2_000, endMs: 5_000 }],
      bgmClip.durationMs,
      { baseDb: 0, duckDepthDb: -14, attackMs: 200, releaseMs: 400, holdMs: 150 },
    );
    const crossfade = normalizeCrossfadeForDuration(650, 850, bgmClip.durationMs);

    const payload = fairlightStateToClipAudioMixPatch(
      { chain, crossfade },
      { enabled: true, points: duckingPoints },
      { projectId: project.id, clip: bgmClip },
    );

    expect(payload).toEqual({
      projectId: project.id,
      clipId: bgmClip.id,
      audioGainDb: -1.5,
      fadeInMs: 0,
      fadeOutMs: 0,
      volumeKeyframes: duckingPoints.map((pt) => ({
        timeMs: pt.timeMs,
        gainDb: Number(pt.gainDb.toFixed(2)),
        interpolation: "linear",
      })),
      eq: {
        enabled: true,
        lowCutHz: 95,
        lowGainDb: -3.5,
        midGainDb: 2.5,
        highGainDb: 4,
      },
      compressor: {
        enabled: true,
        thresholdDb: -22,
        ratio: 4.5,
        attackMs: 8,
        releaseMs: 150,
        makeupGainDb: 3,
      },
      noiseReduction: {
        enabled: true,
        strength: 0.6,
        floorDb: -46,
      },
      reverb: {
        enabled: false,
        preset: "room",
        wetMix: 0.28,
        decaySec: 1.2,
        damping: 0.4,
        preDelayMs: 20,
      },
      echo: {
        enabled: false,
        delayMs: 240,
        feedback: 0.35,
        wetMix: 0.25,
        pingPong: false,
      },
      panKeyframes: [],
      pitchSemitones: 0,
      crossfadeInMs: 650,
      crossfadeOutMs: 850,
    });

    // 4. browser studioClient 経由で永続化し、再取得したタイムラインスナップショットに厳密保存されていること
    const updatedTimeline = await syncClipAudioDspViaClient(client, payload);
    expect(setClipAudioMixSpy).toHaveBeenCalledTimes(1);
    expect(setClipAudioMixSpy).toHaveBeenCalledWith(payload);
    expect(updatedTimeline).not.toBeNull();

    const reloadedTimeline = await client.getTimeline(project.id);
    const persistedClip = reloadedTimeline.tracks.find((t) => t.id === "a_bgm")?.clips[0];
    expect(persistedClip?.audioGainDb).toBe(-1.5);
    expect(persistedClip?.audioDsp?.eq).toEqual(payload.eq);
    expect(persistedClip?.audioDsp?.compressor).toEqual(payload.compressor);
    expect(persistedClip?.audioDsp?.noiseReduction).toEqual(payload.noiseReduction);
    expect(persistedClip?.audioDsp?.crossfadeInMs).toBe(650);
    expect(persistedClip?.audioDsp?.crossfadeOutMs).toBe(850);
    expect(persistedClip?.audioDsp?.volumeKeyframes).toEqual(payload.volumeKeyframes);

    // 5. 正規化スナップショットキーが送信ペイロードと保存済みクリップで完全一致（React 無限同期ループ防止保証）
    expect(persistedClip).toBeDefined();
    if (persistedClip) {
      expect(serializeClipAudioDspSnapshot(persistedClip)).toBe(
        serializeSetClipAudioMixPayload(payload, bgmClip.durationMs),
      );
    }

    // 6. Tauri デスクトップ互換クライアントでも同一インターフェースで動作し、
    //    クリップ長を超えるクロスフェードは安全クランプされ、HPF 無効化時は lowCutHz: null を明示送信する
    const tauriMockClient: Pick<ExtendedStudioClient, "setClipAudioMix"> = {
      setClipAudioMix: vi.fn(async () => reloadedTimeline),
    };
    const hpfDisabledChain = updateEqBandInChain(chain, 0, { enabled: false });
    const clampedPayload = fairlightStateToClipAudioMixPatch(
      { chain: hpfDisabledChain, crossfade: { crossfadeInMs: 10_000, crossfadeOutMs: 8_000 } },
      { enabled: false, points: duckingPoints },
      { projectId: project.id, clip: bgmClip },
    );
    expect(clampedPayload.eq?.lowCutHz).toBeNull();
    expect(clampedPayload.volumeKeyframes).toEqual([]);
    expect(
      (clampedPayload.crossfadeInMs ?? 0) + (clampedPayload.crossfadeOutMs ?? 0),
    ).toBeLessThanOrEqual(bgmClip.durationMs);
    await syncClipAudioDspViaClient(tauriMockClient, clampedPayload);
    expect(tauriMockClient.setClipAudioMix).toHaveBeenCalledWith(clampedPayload);
  });

  it("シナリオ 2 (バックエンド / AI エージェント → GUI 復元): MCP/エージェントが編集した clipAudioDsp を開くと FairlightRackPanel と AudioAutomationEnvelopePanel のスライダー・切替・クロスフェード・音量カーブへ正確に反映される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Agent_Edited_Clip_Dsp_308",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/podcast_bgm.wav"],
    });
    const initialTimeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 10_000 }],
      placementMode: "append",
    });
    const clip = initialTimeline.tracks.find((t) => t.id === "a_bgm")?.clips[0];
    expect(clip).toBeDefined();
    if (!clip) throw new Error("Expected clip");

    // 1. AI エージェント（MCP / CLI）がバックエンド側で clip.audioDsp を直接更新した状態を再現
    const agentDsp: ClipAudioDspSpecDto_Serialize = {
      eq: {
        enabled: true,
        lowCutHz: 110,
        lowGainDb: -2.5,
        midGainDb: 3.5,
        highGainDb: 1.5,
      },
      compressor: {
        enabled: true,
        thresholdDb: -24,
        ratio: 5,
        attackMs: 6,
        releaseMs: 180,
        makeupGainDb: 4,
      },
      noiseReduction: {
        enabled: true,
        strength: 0.75,
        floorDb: -52,
      },
      crossfadeInMs: 400,
      crossfadeOutMs: 900,
      volumeKeyframes: [
        { timeMs: 0, gainDb: 0, interpolation: "linear" },
        { timeMs: 1_500, gainDb: 0, interpolation: "linear" },
        { timeMs: 2_000, gainDb: -16, interpolation: "linear" },
        { timeMs: 6_000, gainDb: -16, interpolation: "linear" },
        { timeMs: 6_500, gainDb: 0, interpolation: "linear" },
        { timeMs: 10_000, gainDb: 0, interpolation: "linear" },
      ],
    };

    const agentUpdatedTimeline = await syncClipAudioDspViaClient(client, {
      projectId: project.id,
      clipId: clip.id,
      audioGainDb: -2.0,
      fadeInMs: 0,
      fadeOutMs: 0,
      ...agentDsp,
    });
    expect(agentUpdatedTimeline).not.toBeNull();
    const agentClip = agentUpdatedTimeline?.tracks.find((t) => t.id === "a_bgm")?.clips[0];
    expect(agentClip?.audioDsp).toBeDefined();
    if (!agentClip) throw new Error("Expected agent clip");

    // 2. clipDspToFairlightRackState がバックエンド値を Fairlight + 音量オートメーション + クロスフェードへ完全復元する
    const hydrated = clipDspToFairlightRackState(agentClip.audioDsp, agentClip.durationMs, {
      clipAudioGainDb: agentClip.audioGainDb,
    });

    expect(hydrated.chain.outputGainDb).toBe(-2.0);
    expect(hydrated.chain.eq.enabled).toBe(true);
    expect(hydrated.chain.eq.bands[0].enabled).toBe(true);
    expect(hydrated.chain.eq.bands[0].frequencyHz).toBe(110);
    expect(hydrated.chain.eq.bands[1].gainDb).toBe(-2.5);
    expect(hydrated.chain.eq.bands[3].gainDb).toBe(3.5);
    expect(hydrated.chain.eq.bands[5].gainDb).toBe(1.5);
    expect(hydrated.chain.dynamics.compressor.enabled).toBe(true);
    expect(hydrated.chain.dynamics.compressor.thresholdDb).toBe(-24);
    expect(hydrated.chain.dynamics.compressor.ratio).toBe(5);
    expect(hydrated.chain.dynamics.compressor.attackMs).toBe(6);
    expect(hydrated.chain.dynamics.compressor.releaseMs).toBe(180);
    expect(hydrated.chain.dynamics.compressor.makeupGainDb).toBe(4);
    expect(hydrated.chain.denoise.enabled).toBe(true);
    expect(hydrated.chain.denoise.reductionDb).toBeCloseTo(36, 1); // 0.75 * 48 = 36 dB
    expect(hydrated.chain.denoise.noiseFloorDb).toBe(-52);
    expect(hydrated.crossfade).toEqual({ crossfadeInMs: 400, crossfadeOutMs: 900 });
    expect(hydrated.volumeAutomation.enabled).toBe(true);
    expect(hydrated.volumeAutomation.points).toHaveLength(6);
    expect(evaluateAutomationGainDb(hydrated.volumeAutomation.points, 4_000)).toBeCloseTo(-16, 4);
    expect(evaluateAutomationGainDb(hydrated.volumeAutomation.points, 8_000)).toBeCloseTo(0, 4);

    // 3. fairlightStudioStore へ復元して再変換しても往復完全一致する（ロスレス往復保証）
    const targetId = `clip:${agentClip.id}`;
    fairlightStudioActions.hydrateTargetFromClipDsp(project.id, targetId, hydrated);
    const session = getFairlightStudioSession(project.id);
    expect(session.clipCrossfadeByTarget[targetId]).toEqual({
      crossfadeInMs: 400,
      crossfadeOutMs: 900,
    });
    const roundTripPayload = fairlightStateToClipAudioMixPatch(
      {
        chain: session.audioChainsByTarget[targetId],
        crossfade: session.clipCrossfadeByTarget[targetId],
      },
      session.volumeAutomationByTarget[targetId],
      { projectId: project.id, clip: agentClip },
    );
    expect(serializeSetClipAudioMixPayload(roundTripPayload, agentClip.durationMs)).toBe(
      serializeClipAudioDspSnapshot(agentClip),
    );

    // 4. FairlightRackPanel + AudioAutomationEnvelopePanel 実描画に同期バッジ・有効切替（純日本語）・クロスフェード・6点カーブが反映される
    const rackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: session.audioChainsByTarget[targetId],
        volumeAutomationPoints: session.volumeAutomationByTarget[targetId].points,
        clipCrossfade: session.clipCrossfadeByTarget[targetId],
        durationMs: agentClip.durationMs,
        targetLabel: "クリップ: podcast_bgm.wav (A1 BGM)",
        boundClipSyncStatus: {
          mode: "synced",
          clipId: agentClip.id,
          clipName: "podcast_bgm.wav",
          trackName: "A1 BGM",
        },
      }),
    );

    expect(rackHtml).toContain('data-testid="fairlight-clip-sync-badge"');
    expect(rackHtml).toContain("対象クリップ: podcast_bgm.wav · 作品へ自動同期");
    expect(rackHtml).toContain('data-testid="fairlight-crossfade-section"');
    expect(rackHtml).toContain('data-crossfade-in-ms="400"');
    expect(rackHtml).toContain('data-crossfade-out-ms="900"');
    expect(rackHtml).toContain("クロスフェード入 (ms)");
    expect(rackHtml).toContain("クロスフェード出 (ms)");
    expect(rackHtml).toContain("キーフレーム 6 点");
    expect(rackHtml).toContain('data-volume-automation-enabled="true"');
    expect(rackHtml).toMatch(/data-testid="fairlight-eq-toggle"[\s\S]*?<span>有効<\/span>/);
    expect(rackHtml).toMatch(/data-testid="fairlight-compressor-toggle"[\s\S]*?<span>有効<\/span>/);
    expect(rackHtml).toMatch(/data-testid="fairlight-denoise-toggle"[\s\S]*?<span>有効<\/span>/);
    expect(rackHtml).not.toContain("EQ ON");
    expect(rackHtml).not.toContain("EQ OFF");

    const envHtml = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: agentClip.durationMs,
        volumeEnabled: hydrated.volumeAutomation.enabled,
        volumePoints: hydrated.volumeAutomation.points,
        onVolumeChange: () => {},
      }),
    );
    expect(envHtml).toContain("キーフレーム 6 点");
    expect(envHtml).toContain('data-volume-automation-enabled="true"');
  });

  it("シナリオ 3 (空タイムラインフォールバック): クリップ未配置でも Fairlight は 30秒のローカル試聴モードでエラーなく動作し、同期バッジに未配置状態を明示する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Empty_Timeline_Audio_308",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const emptyTimeline = await client.getTimeline(project.id);

    // 1. クリップ0件ではバックエンドクリップは null（ローカル試聴）になり、ターゲット標準幅は 30 秒
    const bound = resolveBoundBackendAudioClip(emptyTimeline, null, null, null);
    expect(bound).toBeNull();

    const targets = resolveAudioStudioTargets(emptyTimeline, null, null);
    expect(targets.some((t) => Boolean(t.clipId))).toBe(false);
    expect(targets[targets.length - 1].id).toBe("master");
    expect(targets[targets.length - 1].durationMs).toBe(DEFAULT_AUDIO_AUTOMATION_DURATION_MS);

    // 2. dsp 未設定 (undefined) のハイドレーションも 30秒フラット初期値へ安全フォールバックする
    const fallbackState = clipDspToFairlightRackState(undefined, 0);
    expect(fallbackState.chain.eq.enabled).toBe(false);
    expect(fallbackState.chain.dynamics.compressor.enabled).toBe(false);
    expect(fallbackState.chain.denoise.enabled).toBe(false);
    expect(fallbackState.crossfade).toEqual({ crossfadeInMs: 0, crossfadeOutMs: 0 });
    expect(fallbackState.volumeAutomation.enabled).toBe(false);
    expect(
      fallbackState.volumeAutomation.points[fallbackState.volumeAutomation.points.length - 1]
        .timeMs,
    ).toBe(DEFAULT_AUDIO_AUTOMATION_DURATION_MS);

    // 3. App 経由で空プロジェクトの音声スタジオを開いても 0 エラーで 30.0 秒軸とローカル試聴バッジを描画する
    const appHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(appHtml).toContain('data-testid="fairlight-clip-sync-badge"');
    expect(appHtml).toContain('data-sync-mode="local"');
    expect(appHtml).toContain("クリップ未配置（ローカル試聴）");
    expect(appHtml).toContain("30.0秒");
    expect(appHtml).toContain("等電力クロスフェード");
  });

  it("シナリオ 4 (Issue #339): 新規クリップ同期直後のEQバイパス状態からノードドラッグ・ゲイン操作するとEQ全体が自動有効化し曲線・31バンド重ね表示・バックエンドが一貫同期する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Fairlight_EQ_AutoEnable_339",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/voice_take.wav"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 6_000 }],
      placementMode: "append",
    });
    const clip = timeline.tracks.find((t) => t.id === "a_ambient")?.clips[0];
    expect(clip).toBeDefined();
    if (!clip) throw new Error("Voice clip missing");

    // 1. 初期フラットクリップをハイドレーションすると EQ 全体はバイパス（無効）で初期化される
    const initialRack = clipDspToFairlightRackState(clip.audioDsp, clip.durationMs);
    expect(initialRack.chain.eq.enabled).toBe(false);

    // バイパス中のUIでは帯域カードが「待機」表示でトーンダウンし、矛盾する緑「有効」を出さず、スライダー自体は操作可能なまま表示される
    const bypassedRackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: initialRack.chain,
        durationMs: clip.durationMs,
        targetLabel: "クリップ: voice_take.wav (A2 現場音・声)",
        boundClipSyncStatus: {
          mode: "synced",
          clipId: clip.id,
          clipName: "voice_take.wav",
          trackName: "A2 現場音・声",
        },
      }),
    );
    expect(bypassedRackHtml).toContain('data-eq-bypassed="true"');
    expect(bypassedRackHtml).toContain("バイパス中（操作で自動有効）");
    expect(bypassedRackHtml).toMatch(
      /data-testid="fairlight-eq-band-toggle-3"[\s\S]*?>待機<\/button>/,
    );
    expect(bypassedRackHtml).not.toMatch(
      /data-testid="fairlight-eq-band-toggle-3"[\s\S]*?>有効<\/button>/,
    );
    expect(bypassedRackHtml).toMatch(/aria-label="ゲイン"(?![^>]*disabled)/);

    const bypassedSpecHtml = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain: initialRack.chain,
        defaultOpen: true,
      }),
    );
    expect(bypassedSpecHtml).toContain('data-eq-flat="true"');

    // 2. 帯域4 (MID) をドラッグ / ゲインスライダーで +8.0 dB へ操作すると EQ 全体が自動的に有効化される
    const editedChain = applyInteractiveEqBandEdit(initialRack.chain, 3, {
      frequencyHz: 1_200,
      gainDb: 8.0,
    });
    expect(editedChain.eq.enabled).toBe(true);
    expect(editedChain.eq.bands[3].enabled).toBe(true);
    expect(editedChain.eq.bands[3].gainDb).toBe(8.0);

    // 3. EQグラフ・31バンドスペクトラム重ね表示ともに即座にアクティブかつ非フラットへ切り替わる
    const activeRackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: editedChain,
        durationMs: clip.durationMs,
      }),
    );
    expect(activeRackHtml).toContain('data-eq-bypassed="false"');
    expect(activeRackHtml).toMatch(/data-testid="fairlight-eq-toggle"[\s\S]*?<span>有効<\/span>/);
    expect(activeRackHtml).toMatch(
      /data-testid="fairlight-eq-band-toggle-3"[\s\S]*?>有効<\/button>/,
    );

    const activeSpecHtml = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain: editedChain,
        defaultOpen: true,
      }),
    );
    expect(activeSpecHtml).toContain('data-eq-flat="false"');

    // 4. バックエンドの ClipAudioDspSpec へも eq.enabled=true & midGainDb=+8.0 が即座に同期される
    const syncPayload = fairlightStateToClipAudioMixPatch(
      { chain: editedChain, crossfade: initialRack.crossfade },
      initialRack.volumeAutomation,
      { projectId: project.id, clip },
    );
    expect(syncPayload.eq?.enabled).toBe(true);
    expect(syncPayload.eq?.midGainDb).toBe(8.0);
    const syncedTimeline = await syncClipAudioDspViaClient(client, syncPayload);
    expect(syncedTimeline).not.toBeNull();
    const persistedClip = syncedTimeline?.tracks.find((t) => t.id === "a_ambient")?.clips[0];
    expect(persistedClip?.audioDsp?.eq.enabled).toBe(true);
    expect(persistedClip?.audioDsp?.eq.midGainDb).toBe(8.0);
  });
});
