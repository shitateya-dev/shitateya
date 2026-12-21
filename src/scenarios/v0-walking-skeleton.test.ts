import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  PROJECT_ASPECT_PRESETS,
  ZERO_CLIP_ADJUSTMENT,
  ZERO_COLOR_ADJUSTMENT,
} from "../app/studioTypes";
import {
  audioMixPresetLabel,
  computeDuckingGainAtMs,
  formatTimecode,
  isTrackExcludedByMixPreset,
  stepTimecodeByFrames,
} from "../app/timecode";

describe("Shitateya Photo × Timeline 融合 GUI 利用者シナリオ (Issue #2・#3・#4)", () => {
  it("シナリオ 1 & 2: 新規作成・不正サイズ拒否・PSD 読込・レイヤー操作・色調補正・クロップ・Undo/Redo・静止画書き出し", async () => {
    const client = createBrowserStudioClient();

    // 不正な 0x0 キャンバス寸法は拒否される
    await expect(
      client.createProject({
        name: "Invalid",
        canvas: { width: 0, height: 0, fps: 30, backgroundHex: "#141518" },
      }),
    ).rejects.toThrow();

    // 16:9 プロジェクト作成
    const landscape = PROJECT_ASPECT_PRESETS[0];
    const created = await client.createProject({
      name: "Autumn Portrait",
      canvas: {
        width: landscape.width,
        height: landscape.height,
        fps: landscape.fps,
        backgroundHex: "#141518",
      },
    });
    expect(created.activeWorkspace).toBe("photo");
    expect(created.previewUri).toContain("shitateya-media://");

    // PSD 読み込みで複数レイヤーが非破壊追加される
    const beforeLayers = created.layers.length;
    const afterPsd = await client.importPsd({
      projectId: created.id,
      psdPath: "/assets/poster_layout.psd",
    });
    expect(afterPsd.layers.length).toBeGreaterThan(beforeLayers);
    expect(afterPsd.canUndo).toBe(true);

    // レイヤー可視切替・不透明度 0.75・Multiply ブレンドモード・並び替え
    const topLayer = afterPsd.layers[afterPsd.layers.length - 1];
    const updatedLayer = await client.updateLayer({
      projectId: created.id,
      layerId: topLayer.id,
      visible: false,
      opacity: 0.75,
      blendMode: "multiply",
    });
    const inspected = updatedLayer.layers.find((l) => l.id === topLayer.id);
    expect(inspected?.visible).toBe(false);
    expect(inspected?.opacity).toBe(0.75);
    expect(inspected?.blendMode).toBe("multiply");

    const reversedIds = updatedLayer.layers.map((l) => l.id).reverse();
    const reordered = await client.reorderLayers({
      projectId: created.id,
      orderedLayerIds: reversedIds,
    });
    expect(reordered.layers[0].id).toBe(topLayer.id);

    // 色調補正とクロップを非破壊適用
    const graded = await client.applyMasterAdjustment({
      projectId: created.id,
      adjustment: {
        ...ZERO_COLOR_ADJUSTMENT,
        exposure: 0.4,
        contrast: 0.15,
        saturation: 0.1,
        temperature: 0.12,
      },
    });
    expect(graded.masterAdjustment.exposure).toBe(0.4);

    const cropped = await client.applyCrop({
      projectId: created.id,
      crop: { x: 120, y: 80, width: 1680, height: 920, rotationDeg: 0 },
    });
    expect(cropped.crop?.width).toBe(1680);

    // Undo / Redo で直前状態へ戻し・再適用できる
    const undone = await client.undoProject(created.id);
    expect(undone.crop).toBeNull();
    expect(undone.canRedo).toBe(true);

    const redone = await client.redoProject(created.id);
    expect(redone.crop?.width).toBe(1680);

    // PNG 静止画書き出しにクロップ後寸法が反映される
    const exported = await client.exportImage({
      projectId: created.id,
      outputPath: "autumn_portrait.png",
      format: "png",
    });
    expect(exported.width).toBe(1680);
    expect(exported.height).toBe(920);
    expect(exported.format).toBe("png");
  });

  it("シナリオ 3: Timeline 切替・写真重ね・クリップ補正・トランジション・BGM ダッキング・音楽のみ別版書き出し・字幕編集", async () => {
    const client = createBrowserStudioClient();
    const vertical = PROJECT_ASPECT_PRESETS[1];
    const project = await client.createProject({
      name: "Memory Reel 9x16",
      canvas: {
        width: vertical.width,
        height: vertical.height,
        fps: vertical.fps,
        backgroundHex: "#141518",
      },
    });

    // Photo -> Timeline 1クリック切替
    const switched = await client.setWorkspace({
      projectId: project.id,
      workspace: "timeline",
    });
    expect(switched.activeWorkspace).toBe("timeline");

    const initialTimeline = await client.getTimeline(project.id);
    const trackKinds = initialTimeline.tracks.map((t) => t.kind);
    expect(trackKinds).toContain("video");
    expect(trackKinds).toContain("subtitle");
    expect(trackKinds).toContain("audio_bgm");
    expect(trackKinds).toContain("audio_ambient");
    expect(trackKinds).toContain("audio_sfx");

    // クリップ追加 + クロップ・ズーム/パン + 色調補正 + トランジション
    const withClip = await client.addTimelineClip({
      projectId: project.id,
      trackId: "v2",
      clip: {
        id: "clip_user_photo",
        name: "Photo: family_smile.jpg",
        sourcePath: "studio://photo/family_smile.jpg",
        startMs: 3000,
        durationMs: 5000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM, zoom: 1.25, panY: -0.1 },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT, exposure: 0.3, shadows: 0.25 },
        transitionIn: { kind: "cross_dissolve", durationMs: 600 },
        volumeDb: 0,
        muted: false,
      },
    });
    const v2 = withClip.tracks.find((t) => t.id === "v2");
    expect(v2?.clips.some((c) => c.id === "clip_user_photo")).toBe(true);

    // ダッキング規則 (-12dB) を確認: A2 現場音が鳴っている時刻 4000ms で A1 BGM が減衰する
    const withDuck = await client.upsertDuckingRule({
      projectId: project.id,
      rule: {
        id: "duck_bgm_on_voice",
        triggerTrackId: "a2",
        targetTrackId: "a1",
        attenuationDb: -12,
        attackMs: 100,
        releaseMs: 400,
        enabled: true,
      },
    });
    const fullMixGain = computeDuckingGainAtMs(
      "a1",
      4000,
      withDuck.tracks,
      withDuck.duckingRules,
      "full_mix",
    );
    expect(fullMixGain).toBeLessThan(0.35);

    // 字幕キュー追加
    const withCue = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_finale",
        startMs: 19000,
        endMs: 23000,
        text: "また次の季節も一緒に歩こう",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });
    const sub1 = withCue.tracks.find((t) => t.id === "sub_1");
    expect(sub1?.subtitleCues.some((c) => c.id === "cue_finale")).toBe(true);

    // FullMix 書き出し
    const fullExport = await client.exportVideo({
      projectId: project.id,
      outputPath: "memory_full.mp4",
      width: 1080,
      height: 1920,
      fps: 30,
      mixPreset: "full_mix",
      includeSubtitles: true,
    });
    expect(fullExport.audibleTrackIds).toEqual(expect.arrayContaining(["a1", "a2", "a3"]));

    // 音楽のみプリセット切替: A2/A3 が除外され、BGM ダッキングも自動解除されるが A2 クリップは失われない
    const musicOnlyTl = await client.setAudioMixPreset({
      projectId: project.id,
      preset: "music_only",
    });
    expect(musicOnlyTl.audibleTrackIds).toEqual(["a1"]);
    const ambientTrack = musicOnlyTl.tracks.find((t) => t.id === "a2");
    expect(ambientTrack).toBeDefined();
    expect(ambientTrack && isTrackExcludedByMixPreset(ambientTrack, "music_only")).toBe(true);
    expect(ambientTrack?.clips.length).toBeGreaterThan(0);

    const musicOnlyGain = computeDuckingGainAtMs(
      "a1",
      4000,
      musicOnlyTl.tracks,
      musicOnlyTl.duckingRules,
      "music_only",
    );
    expect(musicOnlyGain).toBe(1);

    const musicExport = await client.exportVideo({
      projectId: project.id,
      outputPath: "memory_music_only.mp4",
      width: 1080,
      height: 1920,
      fps: 30,
      mixPreset: "music_only",
      includeSubtitles: true,
    });
    expect(musicExport.audibleTrackIds).toEqual(["a1"]);
    expect(musicExport.ffmpegFilterSummary).toContain("music_only");

    // 声のみプリセット・標準復帰もデータ破壊なく行える
    const voiceOnlyTl = await client.setAudioMixPreset({
      projectId: project.id,
      preset: "voice_only",
    });
    expect(voiceOnlyTl.audibleTrackIds).toEqual(["a2"]);
    expect(audioMixPresetLabel("full_mix")).toBe("標準（現場音あり）");
    expect(audioMixPresetLabel("music_only")).toBe("音楽のみ");
    expect(audioMixPresetLabel("voice_only")).toBe("声のみ");

    // タイムコードフォーマットとコマ送り
    expect(formatTimecode(65500, 30)).toBe("00:01:05:15");
    expect(stepTimecodeByFrames(1000, 1, 30, 24000)).toBe(1033);
  });

  it("シナリオ 4 & UI フレーム: ライブ同期ステータス・ワークスペースタブ・プロ仕様レイアウト描画", () => {
    const html = renderToStaticMarkup(createElement(App, { client: createBrowserStudioClient() }));
    expect(html).toContain("Photo / Composite");
    expect(html).toContain("Timeline / Edit");
    expect(html).toContain("AI Sync rev.");
    expect(html).toContain("PSD 読込");
    expect(html).toContain("RGB ヒストグラム");
    // チャット欄や AI アシスタントプロンプトが存在しないこと
    expect(html).not.toContain("チャット");
  });
});
