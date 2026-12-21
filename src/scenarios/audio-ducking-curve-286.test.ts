import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App, resolveAudioStudioTargets } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  AudioAutomationEnvelopePanel,
  computeAutomationPointFromPointer,
  ENVELOPE_PAD_BOTTOM,
  ENVELOPE_PAD_LEFT,
  ENVELOPE_PAD_RIGHT,
  ENVELOPE_PAD_TOP,
  ENVELOPE_SVG_HEIGHT,
  ENVELOPE_SVG_WIDTH,
} from "../features/audio/AudioAutomationEnvelopePanel";
import {
  AUDIO_AUTOMATION_CURVE_PRESETS,
  type AudioAutomationPoint,
  buildAudioAutomationPreset,
  buildFallbackSpeechSampleRanges,
  DEFAULT_AUDIO_AUTOMATION_DURATION_MS,
  evaluateAutomationGainDb,
  extractSpeechRangesFromTimeline,
  generateAutoDuckingCurve,
  MAX_AUTOMATION_GAIN_DB,
  MIN_AUTOMATION_GAIN_DB,
  moveAutomationPoint,
  removeAutomationPoint,
  resolveAutomationDurationMs,
  upsertAutomationPoint,
} from "../features/audio/audioAutomationEngine";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import {
  fairlightStudioActions,
  getFairlightStudioSession,
} from "../features/audio/fairlightStudioStore";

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

describe("Fairlight 音量オートメーション＆自動BGMダッキング シナリオ (Issue #286)", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = {
      localStorage: storage,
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

  it("シナリオ 1: キーフレームの追加・移動・削除で evaluateAutomationGainDb が中点の厳密線形補間と両端クランプを返す", () => {
    // 1. 初期状態（空配列）はフォールバック値 0 dB を返し、端点クランプと -48..+12 dB 範囲を守る
    expect(evaluateAutomationGainDb([], 500)).toBe(0);
    expect(evaluateAutomationGainDb([], 500, -6)).toBe(-6);

    // 2. 開始点・終端点・中間の山谷キーフレームを順不同で追加しても timeMs 昇順へ正規化される
    let points: AudioAutomationPoint[] = [];
    points = upsertAutomationPoint(points, { id: "pt-end", timeMs: 4_000, gainDb: 0 }, 4_000);
    points = upsertAutomationPoint(points, { id: "pt-start", timeMs: 1_000, gainDb: -12 }, 4_000);
    points = upsertAutomationPoint(points, { id: "pt-peak", timeMs: 2_000, gainDb: 4 }, 4_000);

    expect(points.map((pt) => pt.id)).toEqual(["pt-start", "pt-peak", "pt-end"]);
    expect(points.map((pt) => pt.timeMs)).toEqual([1_000, 2_000, 4_000]);

    // 端点クランプ（先頭より前・末尾より後は端点値を維持）
    expect(evaluateAutomationGainDb(points, 0)).toBeCloseTo(-12, 6);
    expect(evaluateAutomationGainDb(points, 500)).toBeCloseTo(-12, 6);
    expect(evaluateAutomationGainDb(points, 5_500)).toBeCloseTo(0, 6);

    // 区間中点での厳密線形補間:
    // 1000ms(-12dB) -> 2000ms(+4dB) の中点 1500ms は -4dB
    expect(evaluateAutomationGainDb(points, 1_500)).toBeCloseTo(-4, 6);
    // 2000ms(+4dB) -> 4000ms(0dB) の中点 3000ms は +2dB
    expect(evaluateAutomationGainDb(points, 3_000)).toBeCloseTo(2, 6);

    // 3. キーフレーム移動（範囲外 dB は -48..+12 dB へ安全クランプ）
    const moved = moveAutomationPoint(points, "pt-peak", { timeMs: 3_000, gainDb: 24 }, 4_000);
    expect(moved.find((pt) => pt.id === "pt-peak")).toEqual({
      id: "pt-peak",
      timeMs: 3_000,
      gainDb: MAX_AUTOMATION_GAIN_DB,
    });
    // 1000ms(-12dB) -> 3000ms(+12dB) の中点 2000ms はちょうど 0dB
    expect(evaluateAutomationGainDb(moved, 2_000)).toBeCloseTo(0, 6);

    const movedFloor = moveAutomationPoint(moved, "pt-start", { gainDb: -99 }, 4_000);
    expect(movedFloor.find((pt) => pt.id === "pt-start")?.gainDb).toBe(MIN_AUTOMATION_GAIN_DB);

    // 4. キーフレーム削除で直線が再接続される（1000ms:-12dB -> 4000ms:0dB の中点 2500ms は -6dB）
    const removed = removeAutomationPoint(moved, "pt-peak");
    expect(removed.map((pt) => pt.id)).toEqual(["pt-start", "pt-end"]);
    expect(evaluateAutomationGainDb(removed, 2_500)).toBeCloseTo(-6, 6);

    // 5. SVG キャンバス上のクリック/ドラッグ座標変換が 0dB 基準線と時刻へ正確に写像される
    const rect = { left: 0, top: 0, width: ENVELOPE_SVG_WIDTH, height: ENVELOPE_SVG_HEIGHT };
    const midSvgX =
      ENVELOPE_PAD_LEFT + (ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_LEFT - ENVELOPE_PAD_RIGHT) * 0.5;
    const zeroDbSvgY =
      ENVELOPE_PAD_TOP +
      ((MAX_AUTOMATION_GAIN_DB - 0) / (MAX_AUTOMATION_GAIN_DB - MIN_AUTOMATION_GAIN_DB)) *
        (ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM);
    const pointerResult = computeAutomationPointFromPointer(midSvgX, zeroDbSvgY, rect, 10_000);
    expect(pointerResult.timeMs).toBe(5_000);
    expect(pointerResult.gainDb).toBeCloseTo(0, 1);
  });

  it("シナリオ 2: generateAutoDuckingCurve が2つの声区間でBGMを -14dB へ下げ無音区間で 0dB へ戻し、短い息継ぎ隙間はパンピングせず結合する", () => {
    // 1. 2つの声区間 (1000..3000ms, 6000..8000ms) に対して -14dB・立ち上がり200ms・戻り400ms で生成
    const curve = generateAutoDuckingCurve(
      [
        { startMs: 1_000, endMs: 3_000 },
        { startMs: 6_000, endMs: 8_000 },
      ],
      10_000,
      {
        baseDb: 0,
        duckDepthDb: -14,
        attackMs: 200,
        releaseMs: 400,
        holdMs: 150,
      },
    );

    // 時刻が厳密昇順であること
    for (let i = 1; i < curve.length; i += 1) {
      expect(curve[i].timeMs).toBeGreaterThan(curve[i - 1].timeMs);
    }

    // 発話前 (0ms) は 0 dB、立ち上がり中 (900ms) はちょうど -7 dB
    expect(evaluateAutomationGainDb(curve, 0)).toBeCloseTo(0, 4);
    expect(evaluateAutomationGainDb(curve, 900)).toBeCloseTo(-7, 4);
    // 第1発話区間内 (2000ms) は -14 dB へ確実に下がっている
    expect(evaluateAutomationGainDb(curve, 2_000)).toBeCloseTo(-14, 4);
    // 無音ギャップ (4500ms) では 0 dB へ自然に戻っている
    expect(evaluateAutomationGainDb(curve, 4_500)).toBeCloseTo(0, 4);
    // 第2発話区間内 (7000ms) は再び -14 dB へ下がっている
    expect(evaluateAutomationGainDb(curve, 7_000)).toBeCloseTo(-14, 4);
    // 終了付近 (9500ms) は 0 dB へ復帰している
    expect(evaluateAutomationGainDb(curve, 9_500)).toBeCloseTo(0, 4);

    // 2. 息継ぎ程度の短い隙間 (300ms <= holdMs 150 + attackMs 200 + releaseMs 400 = 750ms) は結合され、
    //    間で不自然に BGM が跳ね上がる（パンピングする）ことがない
    const breathCurve = generateAutoDuckingCurve(
      [
        { startMs: 1_000, endMs: 2_500 },
        { startMs: 2_800, endMs: 4_500 },
      ],
      8_000,
      {
        baseDb: 0,
        duckDepthDb: -14,
        attackMs: 200,
        releaseMs: 400,
        holdMs: 150,
      },
    );
    expect(evaluateAutomationGainDb(breathCurve, 2_650)).toBeCloseTo(-14, 4);
    expect(evaluateAutomationGainDb(breathCurve, 1_800)).toBeCloseTo(-14, 4);
    expect(evaluateAutomationGainDb(breathCurve, 3_600)).toBeCloseTo(-14, 4);
    expect(evaluateAutomationGainDb(breathCurve, 6_000)).toBeCloseTo(0, 4);

    // 3. 4種スタジオカーブプリセットすべての挙動検証
    expect(AUDIO_AUTOMATION_CURVE_PRESETS.map((p) => p.id)).toEqual([
      "fade_in_out",
      "talk_ducking",
      "chorus_swell",
      "flat_reset",
    ]);

    const fadeCurve = buildAudioAutomationPreset("fade_in_out", 10_000);
    expect(evaluateAutomationGainDb(fadeCurve, 0)).toBe(MIN_AUTOMATION_GAIN_DB);
    expect(evaluateAutomationGainDb(fadeCurve, 5_000)).toBeCloseTo(0, 4);
    expect(evaluateAutomationGainDb(fadeCurve, 10_000)).toBe(MIN_AUTOMATION_GAIN_DB);

    const chorusCurve = buildAudioAutomationPreset("chorus_swell", 10_000);
    expect(evaluateAutomationGainDb(chorusCurve, 0)).toBeCloseTo(0, 4);
    expect(evaluateAutomationGainDb(chorusCurve, 6_000)).toBeCloseTo(3, 4);
    expect(evaluateAutomationGainDb(chorusCurve, 10_000)).toBeCloseTo(0, 4);

    const flatCurve = buildAudioAutomationPreset("flat_reset", 10_000);
    expect(evaluateAutomationGainDb(flatCurve, 2_500)).toBeCloseTo(0, 4);

    // 4. タイムライン上の実声トラックから発話区間を抽出し、編集中の BGM トラック自身は除外する
    const extracted = extractSpeechRangesFromTimeline(
      {
        tracks: [
          {
            id: "a_bgm",
            kind: "audio_bgm",
            name: "A1 BGM",
            clips: [{ startMs: 0, durationMs: 10_000 }],
          },
          {
            id: "a_ambient",
            kind: "audio_ambient",
            name: "A2 ナレーション",
            clips: [
              { startMs: 1_200, durationMs: 1_800 },
              { startMs: 5_500, durationMs: 2_000 },
            ],
          },
        ],
      },
      "track:a_bgm",
    );
    expect(extracted).toEqual([
      { startMs: 1_200, endMs: 3_000 },
      { startMs: 5_500, endMs: 7_500 },
    ]);
  });

  it("シナリオ 3: FairlightRackPanel が shrink-0 と日本語表記で AudioAutomationEnvelopePanel を描画し、生成したダッキングカーブを fairlightStudioStore へトラック別に永続化する", () => {
    const projectId = "proj_audio_ducking_286";
    const bgmTargetId = "track:a_bgm";

    // 1. トラック単位で自動ダッキングカーブを生成し、再読み込み後も同一カーブ・設定が復元されること
    fairlightStudioActions.generateVolumeAutoDucking(
      projectId,
      bgmTargetId,
      [
        { startMs: 1_000, endMs: 3_000 },
        { startMs: 6_000, endMs: 8_000 },
      ],
      10_000,
      {
        baseDb: 0,
        duckDepthDb: -16,
        attackMs: 180,
        releaseMs: 420,
        holdMs: 160,
      },
    );

    const beforeReload = getFairlightStudioSession(projectId);
    expect(beforeReload.volumeAutomationByTarget[bgmTargetId]?.enabled).toBe(true);
    expect(
      evaluateAutomationGainDb(beforeReload.volumeAutomationByTarget[bgmTargetId].points, 2_000),
    ).toBeCloseTo(-16, 4);
    expect(
      evaluateAutomationGainDb(beforeReload.volumeAutomationByTarget[bgmTargetId].points, 4_500),
    ).toBeCloseTo(0, 4);

    // ストレージからの再読み込みをシミュレート
    fairlightStudioActions.reloadFromStorageForTesting();

    const restored = getFairlightStudioSession(projectId);
    const restoredTrackAuto = restored.volumeAutomationByTarget[bgmTargetId];
    expect(restoredTrackAuto).toBeDefined();
    expect(restoredTrackAuto.enabled).toBe(true);
    expect(restoredTrackAuto.duckingOptions.duckDepthDb).toBe(-16);
    expect(restoredTrackAuto.duckingOptions.attackMs).toBe(180);
    expect(restoredTrackAuto.duckingOptions.releaseMs).toBe(420);
    expect(restoredTrackAuto.duckingOptions.holdMs).toBe(160);
    expect(evaluateAutomationGainDb(restoredTrackAuto.points, 2_000)).toBeCloseTo(-16, 4);
    expect(evaluateAutomationGainDb(restoredTrackAuto.points, 4_500)).toBeCloseTo(0, 4);
    // 同期されている DSP チェーン側の volumeAutomation にも同一カーブが永続化されている
    expect(restored.audioChainsByTarget[bgmTargetId]?.volumeAutomation.enabled).toBe(true);
    expect(restored.audioChainsByTarget[bgmTargetId]?.volumeAutomation.points.length).toBe(
      restoredTrackAuto.points.length,
    );

    // 2. FairlightRackPanel の SSR 描画で shrink-0（縦潰れ防止）・純日本語見出し・4プリセット・自動ダッキングUIが揃う
    const rackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: restored.audioChainsByTarget[bgmTargetId],
        volumeAutomationPoints: restoredTrackAuto.points,
        duckingCurveOptions: restoredTrackAuto.duckingOptions,
        speechRanges: [
          { startMs: 1_000, endMs: 3_000 },
          { startMs: 6_000, endMs: 8_000 },
        ],
        durationMs: 10_000,
        targetLabel: "トラック: A1 BGM",
      }),
    );

    expect(rackHtml).toMatch(
      /data-testid="fairlight-pitch-automation-rack"[^>]*class="[^"]*\bshrink-0\b/,
    );
    expect(rackHtml).toMatch(
      /data-testid="audio-automation-envelope-panel"[^>]*class="[^"]*\bshrink-0\b/,
    );
    expect(rackHtml).toContain("音量オートメーション＆自動ダッキング");
    expect(rackHtml).toContain("オートメーション曲線");
    expect(rackHtml).toContain("声区間から自動ダッキング生成");
    expect(rackHtml).toContain("下げ幅 (dB)");
    expect(rackHtml).toContain("立ち上がり (ms)");
    expect(rackHtml).toContain("戻り (ms)");
    expect(rackHtml).toContain("保持 (ms)");
    expect(rackHtml).toContain("時刻 (秒)");
    expect(rackHtml).toContain("音量 (dB)");
    expect(rackHtml).toContain("選択点を削除");
    expect(rackHtml).toContain("声区間 2 件検出");
    expect(rackHtml).toContain(`キーフレーム ${restoredTrackAuto.points.length} 点`);
    for (const preset of AUDIO_AUTOMATION_CURVE_PRESETS) {
      expect(rackHtml).toContain(`data-testid="automation-preset-${preset.id}"`);
      expect(rackHtml).toContain(preset.label);
    }
    expect(rackHtml).toContain('data-testid="fairlight-automation-svg"');
    expect(rackHtml).toContain('data-testid="fairlight-automation-path"');
    expect(rackHtml).not.toContain("VOLUME AUTOMATION");
    expect(rackHtml).not.toContain("AUTO DUCKING");

    // 3. 声クリップが無い単体パネル描画でもサンプル声区間フォールバック案内が表示される
    const emptySpeechHtml = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 10_000,
        volumeEnabled: false,
        volumePoints: [],
        onVolumeChange: () => {},
      }),
    );
    expect(emptySpeechHtml).toContain("サンプル声区間を使用");
    expect(emptySpeechHtml).toContain("声区間から自動ダッキング生成");

    // 4. App 経由で音声スタジオを開いたときも縦潰れ防止と純日本語見出しが維持される
    const client = createBrowserStudioClient();
    const appAudioHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(appAudioHtml).toMatch(
      /data-testid="audio-automation-envelope-panel"[^>]*class="[^"]*\bshrink-0\b/,
    );
    expect(appAudioHtml).toContain("音量オートメーション＆自動ダッキング");
    expect(appAudioHtml).toContain("声区間から自動ダッキング生成");
  });

  it("シナリオ 4 (Issue #291): タイムラインが空（totalDurationMs = 0）の初期状態でも 30秒の標準幅で2区間の自動ダッキング波形が 0dB 復帰まで生成され、有効切替ボタンも「有効 / 無効」の日本語表記に統一される", async () => {
    // 1. 空タイムライン（totalDurationMs === 0）でも 1.0 秒へ潰れず 30.0 秒にフォールバックする
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "Empty Audio Ducking 291",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const emptyTimeline = await client.getTimeline(created.id);
    expect(emptyTimeline.totalDurationMs).toBe(0);

    const targets = resolveAudioStudioTargets(emptyTimeline, null, null);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      expect(target.durationMs).toBe(DEFAULT_AUDIO_AUTOMATION_DURATION_MS);
    }
    expect(resolveAutomationDurationMs(0)).toBe(30_000);
    expect(resolveAutomationDurationMs(undefined)).toBe(30_000);
    expect(resolveAutomationDurationMs(6_000)).toBe(6_000);

    // 2. 空タイムライン（0ms）に対して「声区間から自動ダッキング生成」と「トーク自動ダッキング」を実行しても
    //    3点/1秒で -14dB に張り付く破綻波形にならず、30秒幅・10点の2区間ダッキング波形が 0dB まで復帰する
    const fallbackRanges = buildFallbackSpeechSampleRanges(0);
    expect(fallbackRanges).toEqual([
      { startMs: 3_000, endMs: 10_200 },
      { startMs: 16_800, endMs: 24_600 },
    ]);

    const autoGenerated = generateAutoDuckingCurve(fallbackRanges, 0);
    const presetGenerated = buildAudioAutomationPreset("talk_ducking", 0);

    for (const curve of [autoGenerated, presetGenerated]) {
      expect(curve.length).toBe(10);
      expect(curve[0].timeMs).toBe(0);
      expect(curve[curve.length - 1].timeMs).toBe(30_000);
      expect(evaluateAutomationGainDb(curve, 0)).toBeCloseTo(0, 4);
      expect(evaluateAutomationGainDb(curve, 6_000)).toBeCloseTo(-14, 4);
      expect(evaluateAutomationGainDb(curve, 13_500)).toBeCloseTo(0, 4);
      expect(evaluateAutomationGainDb(curve, 20_000)).toBeCloseTo(-14, 4);
      expect(evaluateAutomationGainDb(curve, 28_000)).toBeCloseTo(0, 4);
      expect(evaluateAutomationGainDb(curve, 30_000)).toBeCloseTo(0, 4);
    }

    // ストア経由で talk_ducking を 0ms タイムラインへ適用しても 30秒・10点・末尾 0dB が永続化される
    const projectId = "proj_empty_timeline_291";
    const updatedSession = fairlightStudioActions.applyVolumeAutomationPreset(
      projectId,
      "master",
      "talk_ducking",
      0,
    );
    const storedAuto = updatedSession.volumeAutomationByTarget.master;
    expect(storedAuto.enabled).toBe(true);
    expect(storedAuto.points.length).toBe(10);
    expect(evaluateAutomationGainDb(storedAuto.points, 30_000)).toBeCloseTo(0, 4);

    // 3. durationMs = 0 を受けた AudioAutomationEnvelopePanel の描画でも横軸が 0.0秒..30.0秒、
    //    時刻入力 max="30"、有効切替ボタンが無効時「無効」・有効時「有効」（英語 OFF 不在）になる
    const disabledPanelHtml = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 0,
        volumeEnabled: false,
        volumePoints: [],
        onVolumeChange: () => {},
      }),
    );
    expect(disabledPanelHtml).toContain(">0.0秒<");
    expect(disabledPanelHtml).toContain(">7.5秒<");
    expect(disabledPanelHtml).toContain(">15.0秒<");
    expect(disabledPanelHtml).toContain(">22.5秒<");
    expect(disabledPanelHtml).toContain(">30.0秒<");
    expect(disabledPanelHtml).not.toContain(">1.0秒<");
    expect(disabledPanelHtml).toMatch(/data-testid="automation-point-time-input"[^>]*max="30"/);
    expect(disabledPanelHtml).toMatch(
      /data-testid="automation-lane-toggle"[\s\S]*?<span>無効<\/span><\/button>/,
    );
    expect(disabledPanelHtml).not.toMatch(
      /data-testid="automation-lane-toggle"[\s\S]*?<span>OFF<\/span>/,
    );

    const enabledPanelHtml = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 0,
        volumeEnabled: true,
        volumePoints: presetGenerated,
        onVolumeChange: () => {},
      }),
    );
    expect(enabledPanelHtml).toMatch(
      /data-testid="automation-lane-toggle"[\s\S]*?<span>有効<\/span><\/button>/,
    );

    // 4. 空プロジェクトで App を音声スタジオ起動した実描画でも 30.0秒軸と「無効」表記が反映される
    const appAudioHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(appAudioHtml).toContain(">30.0秒<");
    expect(appAudioHtml).not.toContain(">1.0秒<");
    expect(appAudioHtml).toMatch(/data-testid="automation-point-time-input"[^>]*max="30"/);
    expect(appAudioHtml).toMatch(
      /data-testid="automation-lane-toggle"[\s\S]*?<span>無効<\/span><\/button>/,
    );
  });
});
