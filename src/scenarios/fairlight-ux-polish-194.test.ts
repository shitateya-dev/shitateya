import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import { FairlightMixerConsole } from "../features/audio/FairlightMixerConsole";
import { FairlightRackPanel, syncFairlightMixerTracks } from "../features/audio/FairlightRackPanel";
import {
  evaluateFairlightMixer,
  toggleTrackMute,
  toggleTrackSolo,
  updateBusStrip,
  updateSidechainDucking,
  updateTrackStrip,
} from "../features/audio/fairlightMixerModel";
import {
  computeFairlightMixerTimelineDiff,
  createEmptyFairlightMixerState,
  deriveFairlightMixerTracksFromTimeline,
  fairlightStudioActions,
  syncFairlightMixerWithTimeline,
} from "../features/audio/fairlightStudioStore";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

describe("Fairlight 音響スタジオ 実タイムライン連動・設定保持・ダッキング詳細調整・省スペースヘッダー 利用者シナリオ (Issue #194)", () => {
  beforeEach(() => {
    fairlightStudioActions.resetForTesting();
    resetAudioMixerState();
  });

  afterEach(() => {
    fairlightStudioActions.resetForTesting();
    resetAudioMixerState();
  });

  it("シナリオ 1: ミキサーが仮トラックではなく実タイムラインの音声トラック（＋音声付き映像トラック）を反映し、空作品では追加導線を表示して調整がタイムラインへ同期される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Fairlight_Real_Tracks_Project",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    // 1. 映像素材（音声あり .mp4）を V1 へ、静止画（.png）を V2 へ配置し、追加の音声トラックも作成する
    const addedMedia = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/interview_camera.mp4", "/media/overlay_logo.png"],
    });
    const videoAsset = addedMedia.addedAssets[0];
    const imageAsset = addedMedia.addedAssets[1];

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: videoAsset.id, durationMs: 6000 }],
      placementMode: "append",
    });
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v2",
      items: [{ assetId: imageAsset.id, durationMs: 6000 }],
      placementMode: "append",
    });
    const timeline = await client.addTimelineTrack({
      projectId: project.id,
      id: "audio_narration_custom",
      name: "A4 ナレーター収録",
      kind: "audio_ambient",
    });

    // 2. 実タイムラインから導出されるトラックは V1（音声付き映像）+ 実音声トラック 4 本のみで、静止画 V2 や仮トラックは含まれない
    const derived = deriveFairlightMixerTracksFromTimeline(timeline, addedMedia.addedAssets);
    expect(derived.map((t) => t.id)).toEqual([
      "v1",
      "a_bgm",
      "a_ambient",
      "a_sfx",
      "audio_narration_custom",
    ]);
    expect(derived.map((t) => t.name)).toEqual([
      "V1 メイン映像",
      "A1 BGM",
      "A2 現場音・声",
      "A3 効果音",
      "A4 ナレーター収録",
    ]);

    const syncedState = syncFairlightMixerWithTimeline(
      createEmptyFairlightMixerState(),
      timeline,
      addedMedia.addedAssets,
    );
    const mixerHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        view: "mixer",
        mixerState: syncedState,
        mixerTracks: syncedState.tracks,
      }),
    );

    // 実トラックが描画され、旧仮トラック名は一切出ないこと
    expect(mixerHtml).toContain('data-testid="mixer-track-strip-v1"');
    expect(mixerHtml).toContain('data-testid="mixer-track-strip-a_bgm"');
    expect(mixerHtml).toContain('data-testid="mixer-track-strip-a_ambient"');
    expect(mixerHtml).toContain('data-testid="mixer-track-strip-a_sfx"');
    expect(mixerHtml).toContain('data-testid="mixer-track-strip-audio_narration_custom"');
    expect(mixerHtml).toContain("A4 ナレーター収録");
    expect(mixerHtml).not.toContain('data-testid="mixer-track-strip-v2"');
    expect(mixerHtml).not.toContain("A1 ナレーション");
    expect(mixerHtml).not.toContain("A2 インタビュー");
    expect(mixerHtml).not.toContain("A3 BGM メイン");
    expect(mixerHtml).not.toContain("A4 効果音 (SFX)");

    // 3. ミキサーでフェーダー・パン・ミュート・ソロ・ダッキングを編集すると実タイムライン更新差分が算出され、永続化後も一致する
    let edited = updateTrackStrip(syncedState, "a_bgm", { gainDb: -7.5, pan: -35 });
    edited = toggleTrackMute(edited, "a_sfx");
    edited = toggleTrackSolo(edited, "a_ambient");
    edited = updateSidechainDucking(edited, {
      enabled: true,
      maxReductionDb: 15,
      attackMs: 30,
      releaseMs: 450,
    });

    const diff = computeFairlightMixerTimelineDiff(syncedState, edited, timeline);
    expect(diff.trackMixUpdates).toEqual([
      {
        trackId: "a_bgm",
        gainDb: -7.5,
        gainDbToPersist: -7.5,
        pan: -35,
        panNormalized: -0.35,
      },
    ]);
    expect(diff.muteToggleTrackIds).toEqual(["a_sfx"]);
    expect(diff.soloToggleTrackIds).toEqual(["a_ambient"]);
    expect(diff.duckingRule).toEqual({
      id: "duck_1",
      triggerTrackId: "a_ambient",
      targetTrackId: "a_bgm",
      attenuationDb: -15,
      attackMs: 30,
      releaseMs: 450,
      enabled: true,
    });

    // 算出された差分を実クライアントへ適用し、再読込タイムラインにそのまま反映されることを検証
    for (const u of diff.trackMixUpdates) {
      await client.setTrackAudioMix?.({
        projectId: project.id,
        trackId: u.trackId,
        gainDb: u.gainDbToPersist,
        pan: u.panNormalized,
      });
    }
    for (const trackId of diff.muteToggleTrackIds) {
      await client.setTrackState({ projectId: project.id, trackId, muted: true });
    }
    for (const trackId of diff.soloToggleTrackIds) {
      await client.setTrackState({ projectId: project.id, trackId, solo: true });
    }
    if (diff.duckingRule) {
      await client.upsertDuckingRule({ projectId: project.id, rule: diff.duckingRule });
    }

    const persistedTimeline = await client.getTimeline(project.id);
    const reloadedBgm = persistedTimeline.tracks.find((t) => t.id === "a_bgm");
    const reloadedSfx = persistedTimeline.tracks.find((t) => t.id === "a_sfx");
    const reloadedAmb = persistedTimeline.tracks.find((t) => t.id === "a_ambient");
    expect(reloadedBgm?.gainDb).toBeCloseTo(-7.5, 1);
    expect(reloadedBgm?.pan).toBeCloseTo(-0.35, 2);
    expect(reloadedSfx?.muted).toBe(true);
    expect(reloadedAmb?.solo).toBe(true);
    expect(persistedTimeline.duckingRules[0]?.attenuationDb).toBe(-15);
    expect(persistedTimeline.duckingRules[0]?.attackMs).toBe(30);
    expect(persistedTimeline.duckingRules[0]?.releaseMs).toBe(450);

    // 4. 音声トラックが 0 本の空作品では仮トラックを出さず、日本語の空状態＋ワンクリック追加ボタンを表示する
    const emptyAudioTimeline: TimelineSnapshotDto_Serialize = {
      ...timeline,
      tracks: timeline.tracks.filter((t) => t.kind === "subtitle"),
    };
    const emptyState = syncFairlightMixerWithTimeline(
      createEmptyFairlightMixerState(),
      emptyAudioTimeline,
    );
    expect(emptyState.tracks).toHaveLength(0);
    expect(syncFairlightMixerTracks(syncedState, []).tracks).toHaveLength(0);

    const emptyHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: emptyState,
        onAddAudioTrack: () => {},
      }),
    );
    expect(emptyHtml).toContain('data-testid="fairlight-mixer-empty-tracks"');
    expect(emptyHtml).toContain("音声トラックがまだありません");
    expect(emptyHtml).toContain('data-testid="fairlight-mixer-add-audio-track"');
    expect(emptyHtml).toContain("音声トラックを追加");
    expect(emptyHtml).not.toContain('data-strip-kind="track"');
  });

  it("シナリオ 2: Audio → Timeline → Audio と画面を切り替えても開いていたタブ種別と全チャンネル/バス/ダッキング調整が消えずに保持される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Fairlight_Persist_Studio_Switch",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    // 1. Fairlight ストアへ実タイムラインを同期し、ミキサーコンソールタブ選択＋各チャンネル・サブバス・ダッキングを調整
    fairlightStudioActions.syncFromTimeline(project.id, timeline);
    fairlightStudioActions.setActiveView(project.id, "mixer");
    fairlightStudioActions.setSelectedStripId(project.id, "a_bgm");

    const beforeEdit = fairlightStudioActions.getSession(project.id).mixerState;
    let adjusted = updateTrackStrip(beforeEdit, "a_bgm", {
      gainDb: -5.5,
      pan: 25,
      muted: true,
      outputBus: "bgm",
      fxSends: { reverb: 0.35, delay: 0.15 },
    });
    adjusted = updateTrackStrip(adjusted, "a_ambient", {
      gainDb: 2.0,
      solo: true,
      outputBus: "dialogue",
    });
    adjusted = updateBusStrip(adjusted, "bgm", { gainDb: -2.0 });
    adjusted = updateSidechainDucking(adjusted, {
      enabled: true,
      thresholdDb: -28,
      maxReductionDb: 16,
      attackMs: 15,
      releaseMs: 525,
    });
    fairlightStudioActions.setMixerState(project.id, adjusted);

    // タイムライン側へも同期した状態を再現
    await client.setTrackAudioMix?.({
      projectId: project.id,
      trackId: "a_bgm",
      gainDb: -5.5,
      pan: 0.25,
    });
    await client.setTrackAudioMix?.({
      projectId: project.id,
      trackId: "a_ambient",
      gainDb: 2.0,
      pan: 0,
    });
    await client.setTrackState({ projectId: project.id, trackId: "a_bgm", muted: true });
    await client.setTrackState({ projectId: project.id, trackId: "a_ambient", solo: true });
    const updatedTimeline = await client.getTimeline(project.id);

    // 2. Timeline ワークスペースへ切替（FairlightRackPanel が一度アンマウントされる）
    const timelineHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "timeline" }),
    );
    expect(timelineHtml).toContain('data-testid="workspace-tab-timeline"');

    // 3. 再び Audio ワークスペースへ戻り、タイムライン同期が走っても全設定とミキサー表示タブが保持されている
    fairlightStudioActions.syncFromTimeline(project.id, updatedTimeline);
    const restoredSession = fairlightStudioActions.getSession(project.id);
    expect(restoredSession.activeView).toBe("mixer");
    expect(restoredSession.selectedStripId).toBe("a_bgm");

    const restoredBgm = restoredSession.mixerState.tracks.find((t) => t.id === "a_bgm");
    const restoredAmb = restoredSession.mixerState.tracks.find((t) => t.id === "a_ambient");
    expect(restoredBgm?.gainDb).toBe(-5.5);
    expect(restoredBgm?.pan).toBe(25);
    expect(restoredBgm?.muted).toBe(true);
    expect(restoredBgm?.outputBus).toBe("bgm");
    expect(restoredBgm?.fxSends).toEqual({ reverb: 0.35, delay: 0.15 });
    expect(restoredAmb?.gainDb).toBe(2);
    expect(restoredAmb?.solo).toBe(true);
    expect(restoredSession.mixerState.buses.bgm.gainDb).toBe(-2);
    expect(restoredSession.mixerState.ducking).toMatchObject({
      enabled: true,
      thresholdDb: -28,
      maxReductionDb: 16,
      attackMs: 15,
      releaseMs: 525,
    });

    // 再マウント後の FairlightRackPanel 描画もミキサー表示と調整値を復元していること
    const remountedHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        view: restoredSession.activeView,
        mixerState: restoredSession.mixerState,
        mixerTracks: restoredSession.mixerState.tracks,
        selectedMixerStripId: restoredSession.selectedStripId,
      }),
    );
    expect(remountedHtml).toContain('data-testid="fairlight-rack-panel" data-active-view="mixer"');
    expect(remountedHtml).toContain(
      'role="tab" aria-selected="true" data-testid="fairlight-view-tab-mixer"',
    );
    expect(remountedHtml).toContain('data-testid="mixer-fader-a_bgm" data-gain-db="-5.5"');
    expect(remountedHtml).toContain('data-testid="mixer-pan-dial-a_bgm" data-pan-value="25"');
    expect(remountedHtml).toContain("-16 dB");
    expect(remountedHtml).toContain("525 ms");

    // 4. 別プロジェクトは独立したセッションを持ち、別作品の調整が混ざらない
    const otherSession = fairlightStudioActions.getSession("another_project_id");
    expect(otherSession.activeView).toBe("dsp");
    expect(otherSession.mixerState.ducking.enabled).toBe(false);
  });

  it("シナリオ 3: 自動ダッキングの下げ幅 (dB)・閾値・アタック/リリース時間がミキサーのバス/ダッキングストリップ上で常時調整できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Fairlight_Ducking_Inline_Tuning",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const baseState = syncFairlightMixerWithTimeline(createEmptyFairlightMixerState(), timeline);

    // 1. 初期状態（ダッキング OFF）でも、ミキサー内の専用ダッキングストリップに下げ幅・閾値・アタック・リリース操作欄がすべて見えている
    const initialHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: baseState,
        isPlaying: false,
      }),
    );
    expect(initialHtml).toContain('data-testid="fairlight-mixer-ducking-strip"');
    expect(initialHtml).toContain('data-testid="fairlight-mixer-ducking-depth"');
    expect(initialHtml).toContain('data-testid="fairlight-mixer-ducking-threshold"');
    expect(initialHtml).toContain('data-testid="fairlight-mixer-ducking-attack"');
    expect(initialHtml).toContain('data-testid="fairlight-mixer-ducking-release"');
    expect(initialHtml).toContain('data-testid="fairlight-mixer-ducking-gr-meter"');
    expect(initialHtml).toContain("下げ幅 (減衰)");
    expect(initialHtml).toContain("アタック (下げ始め)");
    expect(initialHtml).toContain("リリース (戻り時間)");

    // 2. 下げ幅を 18 dB、閾値を -30 dB、アタック 10 ms、リリース 750 ms へ調整して有効化すると、減衰計算と表示へ即時反映される
    const tunedState = updateSidechainDucking(baseState, {
      enabled: true,
      maxReductionDb: 18,
      thresholdDb: -30,
      ratio: 6,
      attackMs: 10,
      releaseMs: 750,
    });

    const evalActive = evaluateFairlightMixer(tunedState, {
      isPlaying: true,
      trackInputLevelsDb: { a_ambient: -8, a_bgm: -12 },
    });
    // overshoot = -8 - (-30) = 22 dB, slope = 5/6 -> raw 18.33 dB -> capped at maxReductionDb 18.0 dB
    expect(evalActive.ducking.active).toBe(true);
    expect(evalActive.ducking.gainReductionDb).toBeCloseTo(18.0, 1);
    expect(evalActive.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-30.0, 1);

    const activeHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: tunedState,
        isPlaying: true,
        trackInputLevelsDb: { a_ambient: -8, a_bgm: -12 },
      }),
    );
    expect(activeHtml).toContain("-18 dB");
    expect(activeHtml).toContain("-30 dB");
    expect(activeHtml).toContain("10 ms");
    expect(activeHtml).toContain("750 ms");
    expect(activeHtml).toContain("DUCK -18.0 dB");
  });

  it("シナリオ 4: 1280×720 ノートPC向け 2 段集約ヘッダー構成（重複対象帯なし・外部ファイル出力欄は既定折りたたみ）", () => {
    const client = createBrowserStudioClient();

    // 1. App 経由で Audio スタジオを開いた際、冗長な外側ヘッダー帯がなく 2 段ヘッダーに集約されていること
    const appAudioHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(appAudioHtml).toContain('data-testid="fairlight-studio-header" data-header-rows="2"');
    expect(appAudioHtml).toContain('data-testid="fairlight-header-row-1"');
    expect(appAudioHtml).toContain('data-testid="fairlight-header-row-2"');
    expect(appAudioHtml).toContain('data-testid="audio-studio-target-select"');
    // 旧外側ヘッダー帯（「編集対象:」ラベルと重複ターゲットバッジ）が消え、ヘッダー内に編集対象名が重複しないこと
    expect(appAudioHtml).not.toContain("編集対象:");
    const headerStart = appAudioHtml.indexOf('data-testid="fairlight-studio-header"');
    const headerEnd = appAudioHtml.indexOf('id="fairlight-advanced-ipc-drawer"');
    const studioHeaderHtml = appAudioHtml.slice(headerStart, headerEnd);
    const targetOccurrencesInHeader =
      studioHeaderHtml.split("マスターバス (Master Bus)").length - 1;
    expect(targetOccurrencesInHeader).toBe(1);

    // 2. 生の FFmpeg ファイルパス手入力帯は既定折りたたみ（hidden + data-drawer-open="false"）で縦幅を圧迫しない
    expect(appAudioHtml).toContain('data-testid="fairlight-advanced-drawer-toggle"');
    expect(appAudioHtml).toContain('aria-expanded="false"');
    expect(appAudioHtml).toContain('data-drawer-open="false" hidden=""');

    // 3. 外部出力ドロワーを開くと（ipcDrawerOpen: true）展開表示され、書き出し・計測コントロールが利用可能になる
    const expandedHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        targetLabel: "A1 BGM",
        ipcDrawerOpen: true,
      }),
    );
    expect(expandedHtml).toContain('data-testid="fairlight-advanced-drawer-toggle"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('data-drawer-open="true"');
    expect(expandedHtml).not.toContain('data-drawer-open="true" hidden=""');
    expect(expandedHtml).toContain('data-testid="fairlight-ipc-export-btn"');
    expect(expandedHtml).toContain('data-testid="fairlight-ipc-measure-btn"');
  });
});
