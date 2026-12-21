import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  DEFAULT_SUBTITLE_STYLE,
  ensureShtExtension,
  formatTrackDisplayName,
  PROJECT_ASPECT_PRESETS,
  ZERO_COLOR_ADJUSTMENT,
} from "../app/studioTypes";
import {
  audioMixPresetLabel,
  computeDuckingGainAtMs,
  formatTimecode,
  isTrackExcludedByMixPreset,
  stepTimecodeByFrames,
} from "../app/timecode";

describe("Shitateya クリーン初期状態・.sht・プロタイムライン利用者シナリオ (Issue #11・#12・#13)", () => {
  it("シナリオ 1: クリーン空初期状態（ダミー素材ゼロ）→ Photo 非破壊編集 → Undo/Redo → 静止画書き出し", async () => {
    const client = createBrowserStudioClient();

    // 不正な 0x0 キャンバス寸法は拒否される
    await expect(
      client.createProject({
        name: "Invalid",
        canvas: { width: 0, height: 0, fps: 30, backgroundHex: "#141518" },
      }),
    ).rejects.toThrow();

    // 起動時はクリーンな空プロジェクト（レイヤー 0 件・メディアプール 0 件・空トラック）
    const landscape = PROJECT_ASPECT_PRESETS[0];
    const created = await client.createProject({
      name: "Untitled",
      canvas: {
        width: landscape.width,
        height: landscape.height,
        fps: landscape.fps,
        backgroundHex: "#141518",
      },
    });
    expect(created.activeWorkspace).toBe("photo");
    expect(created.layers).toHaveLength(0);
    expect(created.mediaPool).toHaveLength(0);
    expect(created.filePath).toBeNull();
    expect(created.previewUri).toContain("shitateya-media://");

    const emptyTl = await client.getTimeline(created.id);
    expect(emptyTl.totalDurationMs).toBe(0);
    expect(emptyTl.tracks.every((t) => t.clips.length === 0 && t.subtitleCues.length === 0)).toBe(
      true,
    );
    const subTrack = emptyTl.tracks.find((t) => t.kind === "subtitle");
    expect(subTrack).toBeDefined();
    expect(subTrack && formatTrackDisplayName(subTrack)).toBe("S1 字幕");

    // PSD 読み込みで複数レイヤーが非破壊追加される
    const afterPsd = await client.importPsd({
      projectId: created.id,
      psdPath: "/assets/poster_layout.psd",
    });
    expect(afterPsd.layers.length).toBeGreaterThanOrEqual(2);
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
      outputPath: "poster_final.png",
      format: "png",
    });
    expect(exported.width).toBe(1680);
    expect(exported.height).toBe(920);
    expect(exported.format).toBe("png");
  });

  it("シナリオ 2: 実メディア追加 → 複数クリップ直列連結(重なりゼロ) → 上位トラック重ね → 移動/トリム/分割/削除 → 字幕/KF/エフェクト → .sht 保存＆再読込", async () => {
    const client = createBrowserStudioClient();
    const vertical = PROJECT_ASPECT_PRESETS[1];
    const project = await client.createProject({
      name: "Campaign Reel",
      canvas: {
        width: vertical.width,
        height: vertical.height,
        fps: vertical.fps,
        backgroundHex: "#141518",
      },
    });

    const switched = await client.setWorkspace({
      projectId: project.id,
      workspace: "timeline",
    });
    expect(switched.activeWorkspace).toBe("timeline");

    // 1. 実メディア素材をメディアプールへ一括登録（動画2本・写真1枚・BGM1本・現場音1本）
    const addedMedia = await client.addMediaAssets({
      projectId: project.id,
      paths: [
        "/media/scene_01.mp4",
        "/media/scene_02.mp4",
        "/media/overlay_photo.png",
        "/media/theme_bgm.wav",
        "/media/narration.wav",
      ],
    });
    expect(addedMedia.project.mediaPool).toHaveLength(5);
    const [vid1, vid2, still1, bgm1, voice1] = addedMedia.addedAssets;
    expect(vid1.thumbnailUri).toContain("shitateya-media://localhost/media-thumb/");
    expect(bgm1.waveformPeaks.length).toBe(64);

    // 2. 動画 2 本を直列連結（append）で追加 → 重なりゼロで順番に並ぶこと
    const afterSerial = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [
        { assetId: vid1.id, durationMs: 6000 },
        { assetId: vid2.id, durationMs: 5000 },
      ],
      placementMode: "append",
    });
    const v1Clips = afterSerial.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1Clips).toHaveLength(2);
    expect(v1Clips[0].startMs).toBe(0);
    expect(v1Clips[0].durationMs).toBe(6000);
    expect(v1Clips[1].startMs).toBe(6000);
    expect(v1Clips[1].durationMs).toBe(5000);

    // 3. 写真を上位トラックへ重ねて追加（overlay）→ v2 へ重なりなしで配置される
    const afterOverlay = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v2",
      items: [{ assetId: still1.id, durationMs: 3000 }],
      placementMode: "overlay",
      startMs: 1500,
    });
    const v2Clips = afterOverlay.tracks.find((t) => t.id === "v2")?.clips ?? [];
    expect(v2Clips).toHaveLength(1);
    expect(v2Clips[0].startMs).toBe(1500);

    // 4. クリップ移動・トリム・ブレード分割・削除・トラック状態変更
    const overlayClipId = v2Clips[0].id;
    const afterMove = await client.moveTimelineClip({
      projectId: project.id,
      fromTrackId: "v2",
      clipId: overlayClipId,
      toTrackId: "v2",
      targetStartMs: 2000,
    });
    expect(afterMove.tracks.find((t) => t.id === "v2")?.clips[0].startMs).toBe(2000);

    const afterTrim = await client.trimTimelineClip({
      projectId: project.id,
      trackId: "v2",
      clipId: overlayClipId,
      startMs: 2500,
      durationMs: 4000,
      sourceInMs: 500,
    });
    const trimmedClip = afterTrim.tracks.find((t) => t.id === "v2")?.clips[0];
    expect(trimmedClip?.startMs).toBe(2500);
    expect(trimmedClip?.durationMs).toBe(4000);
    expect(trimmedClip?.sourceInMs).toBe(500);

    // 4500ms 位置でブレード分割
    const splitRes = await client.splitTimelineClip({
      projectId: project.id,
      trackId: "v2",
      clipId: overlayClipId,
      splitAtMs: 4500,
    });
    const splitV2Clips = splitRes.timeline.tracks.find((t) => t.id === "v2")?.clips ?? [];
    expect(splitV2Clips).toHaveLength(2);
    expect(splitV2Clips[0].durationMs).toBe(2000);
    expect(splitV2Clips[1].id).toBe(splitRes.rightClipId);
    expect(splitV2Clips[1].startMs).toBe(4500);
    expect(splitV2Clips[1].durationMs).toBe(2000);

    // 分割右クリップを削除
    const afterRemove = await client.removeTimelineClip({
      projectId: project.id,
      trackId: "v2",
      clipId: splitRes.rightClipId,
    });
    expect(afterRemove.tracks.find((t) => t.id === "v2")?.clips).toHaveLength(1);

    // 5. キーフレーム & エフェクトスタック
    const mainClipId = v1Clips[0].id;
    const withKf = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: "v1",
      clipId: mainClipId,
      keyframe: {
        id: "kf_zoom_in",
        property: "zoom",
        timeMs: 1000,
        value: 1.2,
        easing: "ease_in_out",
      },
    });
    expect(withKf.tracks.find((t) => t.id === "v1")?.clips[0].keyframes).toHaveLength(1);

    const withEffect = await client.addClipEffect({
      projectId: project.id,
      trackId: "v1",
      clipId: mainClipId,
      effect: {
        id: "eff_blur_1",
        kind: "gaussian_blur",
        enabled: true,
        intensity: 8,
        colorHex: null,
        secondary: null,
      },
    });
    expect(withEffect.tracks.find((t) => t.id === "v1")?.clips[0].effects).toHaveLength(1);

    // 6. 汎用字幕キュー追加・スタイル設定・SRT 書出
    const withCue = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_intro",
        startMs: 1000,
        endMs: 4500,
        text: "新コレクションのご紹介",
        style: {
          ...DEFAULT_SUBTITLE_STYLE,
          position: "bottom",
          fontSize: 48,
          animation: "fade",
        },
      },
    });
    expect(withCue.tracks.find((t) => t.id === "sub_1")?.subtitleCues).toHaveLength(1);

    const srtText = await client.exportSubtitlesSrt({
      projectId: project.id,
      trackId: "sub_1",
    });
    expect(srtText).toContain("00:00:01,000 --> 00:00:04,500");
    expect(srtText).toContain("新コレクションのご紹介");

    // 7. 音声追加 + ダッキング + オーディオミックスプリセット切替 + MP4 書き出し
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: bgm1.id, durationMs: 11000 }],
      placementMode: "append",
    });
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: voice1.id, durationMs: 4000 }],
      placementMode: "append",
      startMs: 2000,
    });

    const withDuck = await client.upsertDuckingRule({
      projectId: project.id,
      rule: {
        id: "duck_bgm_on_voice",
        triggerTrackId: "a_ambient",
        targetTrackId: "a_bgm",
        attenuationDb: -12,
        attackMs: 100,
        releaseMs: 400,
        enabled: true,
      },
    });
    const fullMixGain = computeDuckingGainAtMs(
      "a_bgm",
      3000,
      withDuck.tracks,
      withDuck.duckingRules,
      "full_mix",
    );
    expect(fullMixGain).toBeLessThan(0.35);

    const musicOnlyTl = await client.setAudioMixPreset({
      projectId: project.id,
      preset: "music_only",
    });
    expect(musicOnlyTl.audibleTrackIds).toEqual(["a_bgm"]);
    const ambientTrack = musicOnlyTl.tracks.find((t) => t.id === "a_ambient");
    expect(ambientTrack && isTrackExcludedByMixPreset(ambientTrack, "music_only")).toBe(true);

    const musicOnlyGain = computeDuckingGainAtMs(
      "a_bgm",
      3000,
      musicOnlyTl.tracks,
      musicOnlyTl.duckingRules,
      "music_only",
    );
    expect(musicOnlyGain).toBe(1);

    const trackStateUpdated = await client.setTrackState({
      projectId: project.id,
      trackId: "v2",
      visible: false,
    });
    expect(trackStateUpdated.tracks.find((t) => t.id === "v2")?.visible).toBe(false);

    const musicExport = await client.exportVideo({
      projectId: project.id,
      outputPath: "campaign_music_only.mp4",
      width: 1080,
      height: 1920,
      fps: 30,
      mixPreset: "music_only",
      includeSubtitles: true,
    });
    expect(musicExport.audibleTrackIds).toEqual(["a_bgm"]);
    expect(musicExport.ffmpegFilterSummary).toContain("music_only");

    // 8. 独自 `.sht` 保存 → 再読込で全データ復元
    expect(ensureShtExtension("/tmp/campaign_reel")).toBe("/tmp/campaign_reel.sht");
    const saved = await client.saveProject({
      projectId: project.id,
      path: "/tmp/campaign_reel.sht",
    });
    expect(saved.filePath).toBe("/tmp/campaign_reel.sht");

    const reopened = await client.openProject({ path: "/tmp/campaign_reel.sht" });
    expect(reopened.mediaPool).toHaveLength(5);
    const reopenedTl = await client.getTimeline(reopened.id);
    expect(reopenedTl.tracks.find((t) => t.id === "v1")?.clips).toHaveLength(2);
    expect(reopenedTl.tracks.find((t) => t.id === "v1")?.clips[0].keyframes).toHaveLength(1);
    expect(reopenedTl.tracks.find((t) => t.id === "v1")?.clips[0].effects).toHaveLength(1);
    expect(reopenedTl.tracks.find((t) => t.id === "sub_1")?.subtitleCues).toHaveLength(1);

    expect(audioMixPresetLabel("full_mix")).toBe("標準（現場音あり）");
    expect(audioMixPresetLabel("music_only")).toBe("音楽のみ");
    expect(audioMixPresetLabel("voice_only")).toBe("声のみ");
    expect(formatTimecode(65500, 30)).toBe("00:01:05:15");
    expect(stepTimecodeByFrames(1000, 1, 30, 24000)).toBe(1033);
  });

  it("シナリオ 3: UI 初期描画にダミー素材名・歌詞・チャット欄が存在しないこと", () => {
    const html = renderToStaticMarkup(createElement(App, { client: createBrowserStudioClient() }));
    expect(html).toContain("Photo / Composite");
    expect(html).toContain("Timeline / Edit");
    expect(html).toContain("AI Sync rev.");
    expect(html).toContain("PSD 読込");
    expect(html).toContain("RGB ヒストグラム");
    // ダミー素材・歌詞・AI チャット装飾が存在しないこと
    expect(html).not.toContain("Autumn_Memories_2026");
    expect(html).not.toContain("street_evening_01.mp4");
    expect(html).not.toContain("harbor_sunset_02.mp4");
    expect(html).not.toContain("歌詞");
    expect(html).not.toContain("チャット");
  });
});
