import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserStudioClient,
  getStudioSessionBridgeForClient,
  setActiveStudioSessionBridge,
} from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import {
  buildSlotEntranceKeyframes,
  clearBrowserCustomScenePresetsStorage,
  computeSlotPreviewRect,
  createBrowserScenePresetsClient,
  createTauriScenePresetsClient,
  detectSlotEntranceKind,
  getBuiltinSceneCompositionPresets,
  getScenePresetsState,
  PresetsBrowserPanel,
  SceneCompositionPresetsPanel,
  SceneLayoutSvgPreview,
  scenePresetsStoreActions,
} from "../features/presets";
import { computeSlotPreviewLabelLayouts } from "../features/presets/SceneCompositionPresetsPanel";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import type { commands, SceneCompositionPresetDto_Deserialize } from "../generated/bindings";

describe("Issue #370 汎用Nスロット・シーン構成プリセットスタジオ GUI シナリオ", () => {
  beforeEach(() => {
    clearBrowserCustomScenePresetsStorage();
    setActiveStudioSessionBridge(null);
    scenePresetsStoreActions.resetForTests(createBrowserScenePresetsClient());
  });

  afterEach(() => {
    clearBrowserCustomScenePresetsStorage();
    setActiveStudioSessionBridge(null);
  });

  it("シナリオ 1: 標準 4 シーンプリセット一覧・SVG レイアウトプレビュー（スロット座標・Z順・時間差矢印・装飾枠）・Tauri IPC ブリッジが正しく動作する", async () => {
    const listed = await scenePresetsStoreActions.refreshPresets();
    expect(listed.length).toBe(4);
    expect(listed.map((p) => p.name)).toEqual([
      "縦3段・左右時間差フェードイン",
      "映画フィルム枠・上下2分割",
      "4枚重ねコラージュ（画像・動画混在）",
      "シネマスコープ劇的演出（2.35:1黒帯＋既定字幕）",
    ]);

    // 1. 縦3段プレビュー: 3スロットの正規化座標が上下3段に並び、左右時間差の矢印方向が検出される
    const threeRow = listed[0];
    expect(threeRow.slots.map((s) => detectSlotEntranceKind(s))).toEqual([
      "from_left",
      "from_right",
      "from_left",
    ]);
    const rects = threeRow.slots.map((s) => computeSlotPreviewRect(s));
    expect(rects[0].y).toBeLessThan(rects[1].y);
    expect(rects[1].y).toBeLessThan(rects[2].y);

    const threeRowSvg = renderToStaticMarkup(
      createElement(SceneLayoutSvgPreview, { preset: threeRow }),
    );
    expect(threeRowSvg).toContain('data-testid="scene-stage-svg-preview"');
    expect(threeRowSvg).toContain('data-slot-preview="row_top"');
    expect(threeRowSvg).toContain('data-slot-preview="row_mid"');
    expect(threeRowSvg).toContain('data-slot-preview="row_bottom"');
    expect(threeRowSvg).toContain("+350ms");
    expect(threeRowSvg).toContain("+700ms");
    expect(threeRowSvg).toContain("Z0 →");
    expect(threeRowSvg).toContain("Z1 ←");

    // 2. 映画フィルム枠・上下2分割: film_strip_frame と split_divider のSVGオーバーレイが描画される
    const filmstrip = listed[1];
    const filmSvg = renderToStaticMarkup(
      createElement(SceneLayoutSvgPreview, { preset: filmstrip }),
    );
    expect(filmSvg).toContain('data-overlay-preview="film_strip_frame"');
    expect(filmSvg).toContain('data-overlay-preview="split_divider"');

    // 3. シネマスコープ劇的演出: cinema_letterbox と既定字幕サンプルがSVGに描画される
    const cinema = listed[3];
    const cinemaSvg = renderToStaticMarkup(
      createElement(SceneLayoutSvgPreview, { preset: cinema }),
    );
    expect(cinemaSvg).toContain('data-overlay-preview="cinema_letterbox"');
    expect(cinemaSvg).toContain('data-subtitle-preview="true"');

    // 4. PresetsBrowserPanel の「シーン構成 (複数素材)」タブ切替描画
    const browserHtml = renderToStaticMarkup(
      createElement(PresetsBrowserPanel, { initialScope: "scene" }),
    );
    expect(browserHtml).toContain('data-testid="presets-browser-scope-tabs"');
    expect(browserHtml).toContain("単一クリップ");
    expect(browserHtml).toContain("シーン構成 (複数素材)");
    expect(browserHtml).toContain('data-testid="scene-composition-presets-panel"');
    expect(browserHtml).toContain("タイムライン区間をプリセット化");
    expect(browserHtml).toContain("字幕トラックの既定デザイン設定");

    // 5. Tauri IPC クライアントが PR #385 の 6 コマンドへそのまま委譲することを確認
    const mockCommands = {
      listSceneCompositionPresets: vi.fn().mockResolvedValue(getBuiltinSceneCompositionPresets()),
      saveSceneCompositionPreset: vi.fn().mockResolvedValue(threeRow),
      deleteSceneCompositionPreset: vi.fn().mockResolvedValue(null),
      captureTimelineRangeAsScenePreset: vi.fn().mockResolvedValue(threeRow),
      applySceneCompositionPreset: vi.fn().mockResolvedValue({
        timeline: {
          projectId: "proj_1",
          width: 1920,
          height: 1080,
          fps: 30,
          totalDurationMs: 4000,
          activeMixPreset: "youtube_narration",
          audibleTrackIds: [],
          tracks: [],
          duckingRules: [],
          revision: 2,
        },
        presetId: threeRow.id,
        presetName: threeRow.name,
        insertAtMs: 0,
        durationMs: 4000,
        createdClipIds: ["c1", "c2", "c3"],
        createdTrackIds: ["t1", "t2", "t3"],
        subtitleDefaultApplied: false,
      }),
      applySubtitleDefaultPreset: vi.fn().mockResolvedValue({
        timeline: {
          projectId: "proj_1",
          width: 1920,
          height: 1080,
          fps: 30,
          totalDurationMs: 0,
          activeMixPreset: "youtube_narration",
          audibleTrackIds: [],
          tracks: [],
          duckingRules: [],
          revision: 3,
        },
        presetId: "builtin_subtitle_cinematic_thin",
        presetName: "シネマティック細字",
        trackId: "sub_1",
        updatedCueCount: 2,
        style: DEFAULT_SUBTITLE_STYLE,
      }),
    } as unknown as typeof commands;

    const tauriClient = createTauriScenePresetsClient(mockCommands);
    expect(tauriClient.mode).toBe("tauri");
    await tauriClient.listSceneCompositionPresets();
    await tauriClient.saveSceneCompositionPreset({
      id: "custom_ipc",
      name: "IPC検証",
      defaultDurationMs: 3000,
      slots: [],
    });
    await tauriClient.deleteSceneCompositionPreset("custom_ipc");
    await tauriClient.captureTimelineRangeAsScenePreset({
      projectId: "proj_1",
      startMs: 0,
      endMs: 3000,
      id: "cap_1",
      name: "抽出",
    });
    await tauriClient.applySceneCompositionPreset({
      projectId: "proj_1",
      presetId: threeRow.id,
      mediaAssetIds: ["a1"],
      insertAtMs: 0,
    });
    await tauriClient.applySubtitleDefaultPreset({
      projectId: "proj_1",
      presetId: "builtin_subtitle_cinematic_thin",
    });

    expect(mockCommands.listSceneCompositionPresets).toHaveBeenCalledTimes(1);
    expect(mockCommands.saveSceneCompositionPreset).toHaveBeenCalledTimes(1);
    expect(mockCommands.deleteSceneCompositionPreset).toHaveBeenCalledWith({ id: "custom_ipc" });
    expect(mockCommands.captureTimelineRangeAsScenePreset).toHaveBeenCalledTimes(1);
    expect(mockCommands.applySceneCompositionPreset).toHaveBeenCalledTimes(1);
    expect(mockCommands.applySubtitleDefaultPreset).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 2: 任意の 5 スロット・カスタムシーン構成を作成・永続化・再読込・削除でき、固定テンプレート上限が存在しない", async () => {
    const fiveSlotPreset: SceneCompositionPresetDto_Deserialize = {
      id: "scene_custom_5slot_showcase",
      name: "5面ダイナミック・ショーケース",
      description: "5枚の画像・動画・3D素材を重ね順0..4で時間差配置する汎用5スロット構成",
      isBuiltin: false,
      tags: ["scene", "custom", "5slots"],
      defaultDurationMs: 5000,
      slots: [
        {
          slotKey: "slot_1",
          label: "背景メイン",
          acceptedKinds: ["video", "image"],
          zOrder: 0,
          startOffsetMs: 0,
          posX: 0,
          posY: 0,
          scale: 1,
          rotation: 0,
          opacity: 1,
          keyframes: buildSlotEntranceKeyframes("fade_in", 0, 0, 1),
          effects: [],
        },
        {
          slotKey: "slot_2",
          label: "左上カード",
          acceptedKinds: ["image"],
          zOrder: 1,
          startOffsetMs: 200,
          posX: -0.32,
          posY: -0.25,
          scale: 0.34,
          rotation: 0,
          opacity: 1,
          keyframes: buildSlotEntranceKeyframes("from_left", -0.32, -0.25, 0.34),
          effects: [],
        },
        {
          slotKey: "slot_3",
          label: "右上カード",
          acceptedKinds: ["video"],
          zOrder: 2,
          startOffsetMs: 400,
          posX: 0.32,
          posY: -0.25,
          scale: 0.34,
          rotation: 0,
          opacity: 1,
          keyframes: buildSlotEntranceKeyframes("from_right", 0.32, -0.25, 0.34),
          effects: [],
        },
        {
          slotKey: "slot_4",
          label: "左下カード",
          acceptedKinds: ["image", "video"],
          zOrder: 3,
          startOffsetMs: 600,
          posX: -0.28,
          posY: 0.25,
          scale: 0.36,
          rotation: 0,
          opacity: 1,
          keyframes: buildSlotEntranceKeyframes("from_bottom", -0.28, 0.25, 0.36),
          effects: [],
        },
        {
          slotKey: "slot_5",
          label: "前景3Dアクセント",
          acceptedKinds: ["model3d"],
          zOrder: 4,
          startOffsetMs: 850,
          posX: 0.26,
          posY: 0.22,
          scale: 0.38,
          rotation: 0,
          opacity: 1,
          keyframes: buildSlotEntranceKeyframes("pop_in", 0.26, 0.22, 0.38),
          effects: [],
        },
      ],
      overlays: [
        {
          kind: "film_strip_frame",
          edge: "top_bottom",
          barRatio: 0.1,
          frameColorHex: "#0d0d0f",
          holeColorHex: "#f2efe9",
          holeCount: 12,
          borderPx: 2,
        },
      ],
      sceneColorGrade: {
        exposure: 0,
        contrast: 0.22,
        highlights: -0.04,
        shadows: -0.08,
        saturation: -0.04,
        temperature: 0.1,
        tint: 0,
      },
      subtitleDefault: null,
    };

    const saved = await scenePresetsStoreActions.savePreset(fiveSlotPreset);
    expect(saved).not.toBeNull();
    expect(saved?.slots.length).toBe(5);
    expect(saved?.isBuiltin).toBe(false);

    // ストアを再初期化しても永続化済み 5 スロット構成が再読込される
    scenePresetsStoreActions.resetForTests(createBrowserScenePresetsClient());
    const reloaded = await scenePresetsStoreActions.refreshPresets();
    expect(reloaded.length).toBe(5); // 4 builtin + 1 custom
    const found = reloaded.find((p) => p.id === "scene_custom_5slot_showcase");
    expect(found).toBeDefined();
    expect(found?.slots.length).toBe(5);
    expect(found?.slots.map((s) => s.zOrder)).toEqual([0, 1, 2, 3, 4]);
    expect(found?.overlays[0]?.kind).toBe("film_strip_frame");

    // 5スロットすべてがSVGプレビューへ描画される
    if (!found) {
      throw new Error("Expected saved 5-slot preset to reload");
    }
    const fiveSvg = renderToStaticMarkup(createElement(SceneLayoutSvgPreview, { preset: found }));
    for (let i = 1; i <= 5; i += 1) {
      expect(fiveSvg).toContain(`data-slot-preview="slot_${i}"`);
    }

    // 標準プリセットの削除は保護される
    const builtinDel = await scenePresetsStoreActions.deletePreset(
      "builtin_scene_staggered_3row_gallery",
    );
    expect(builtinDel).toBe(false);
    expect(getScenePresetsState().lastError).toContain("削除できません");

    // カスタム5スロットプリセットは正常に削除できる
    const customDel = await scenePresetsStoreActions.deletePreset("scene_custom_5slot_showcase");
    expect(customDel).toBe(true);
    expect(getScenePresetsState().presets.length).toBe(4);
  });

  it("シナリオ 3: 複数トラックのタイムライン区間をシーンプリセットへ逆変換し、別素材を差し替えてマルチトラックへ一括展開できる", async () => {
    const studioClient = createBrowserStudioClient();
    const bridge = getStudioSessionBridgeForClient(studioClient);
    setActiveStudioSessionBridge(bridge);

    const project = await studioClient.createProject({
      name: "シーン逆変換テスト作品",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });
    const addedMedia = await studioClient.addMediaAssets({
      projectId: project.id,
      paths: [
        "/media/orig_a.png",
        "/media/orig_b.mp4",
        "/media/swap_photo_1.png",
        "/media/swap_video_2.mp4",
      ],
    });
    expect(addedMedia.addedAssets.length).toBe(4);

    // 2本の映像トラックへ時間差・座標差のあるクリップを配置
    let timeline = await studioClient.getTimeline(project.id);
    const track1 = timeline.tracks.find((t) => t.kind === "video");
    if (!track1) {
      throw new Error("Expected initial video track");
    }
    timeline = await studioClient.addTimelineClip({
      projectId: project.id,
      trackId: track1.id,
      clip: {
        id: "orig_clip_1",
        name: "元上段クリップ",
        sourcePath: "/media/orig_a.png",
        startMs: 1000,
        durationMs: 3000,
        sourceInMs: 0,
        transform: {
          zoom: 0.65,
          panX: -0.2,
          panY: -0.18,
          rotationDeg: 0,
          opacity: 1,
          cropX: 0,
          cropY: 0.25,
          cropWidth: 1,
          cropHeight: 0.5,
        },
        adjustment: {
          exposure: 0,
          contrast: 0,
          highlights: 0,
          shadows: 0,
          saturation: 0,
          temperature: 0,
          tint: 0,
        },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    timeline = await studioClient.addTimelineTrack({
      projectId: project.id,
      id: "track_v2",
      kind: "video",
      name: "映像 V2",
    });
    const videoTracks = timeline.tracks.filter((t) => t.kind === "video");
    const track2 = videoTracks[1];
    timeline = await studioClient.addTimelineClip({
      projectId: project.id,
      trackId: track2.id,
      clip: {
        id: "orig_clip_2",
        name: "元下段クリップ",
        sourcePath: "/media/orig_b.mp4",
        startMs: 1450,
        durationMs: 2550,
        sourceInMs: 0,
        transform: {
          zoom: 0.6,
          panX: 0.22,
          panY: 0.2,
          rotationDeg: 0,
          opacity: 0.95,
          cropX: 0,
          cropY: 0,
          cropWidth: 1,
          cropHeight: 1,
        },
        adjustment: {
          exposure: 0,
          contrast: 0,
          highlights: 0,
          shadows: 0,
          saturation: 0,
          temperature: 0,
          tint: 0,
        },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    // 1. タイムライン区間 [1000ms, 4000ms] をシーンプリセットへ逆変換
    const captured = await scenePresetsStoreActions.captureTimelineRange({
      projectId: project.id,
      startMs: 1000,
      endMs: 4000,
      id: "scene_captured_dual_layer",
      name: "元シーン逆変換プリセット",
      description: "2トラック時間差シーンの逆変換",
      tags: ["captured"],
    });
    expect(captured).not.toBeNull();
    expect(captured?.defaultDurationMs).toBe(3000);
    expect(captured?.slots.length).toBe(2);
    expect(captured?.slots[0].zOrder).toBe(0);
    expect(captured?.slots[0].startOffsetMs).toBe(0);
    expect(captured?.slots[0].crop?.height).toBeCloseTo(0.5, 2);
    expect(captured?.slots[1].zOrder).toBe(1);
    expect(captured?.slots[1].startOffsetMs).toBe(450);
    expect(captured?.slots[1].posX).toBeCloseTo(0.22, 2);

    // 2. 別素材（swap_photo_1, swap_video_2）を差し替えて 5.0 秒地点へ展開
    const swapIds = [addedMedia.addedAssets[2].id, addedMedia.addedAssets[3].id];
    const applied = await scenePresetsStoreActions.applyScenePreset({
      projectId: project.id,
      presetId: "scene_captured_dual_layer",
      mediaAssetIds: swapIds,
      insertAtMs: 5000,
      durationMs: 3000,
      applySubtitleDefault: false,
    });
    expect(applied).not.toBeNull();
    expect(applied?.createdClipIds.length).toBe(2);

    const updatedTimeline = await studioClient.getTimeline(project.id);
    const vTracksAfter = updatedTimeline.tracks.filter((t) => t.kind === "video");
    const newClip1 = vTracksAfter[0].clips.find((c) => c.id === applied?.createdClipIds[0]);
    const newClip2 = vTracksAfter[1].clips.find((c) => c.id === applied?.createdClipIds[1]);
    expect(newClip1?.sourcePath).toBe("/media/swap_photo_1.png");
    expect(newClip1?.startMs).toBe(5000);
    expect(newClip2?.sourcePath).toBe("/media/swap_video_2.mp4");
    expect(newClip2?.startMs).toBe(5450);
    expect(newClip2?.transform.panX).toBeCloseTo(0.22, 2);

    // 3. シネマスコープ劇的演出を展開すると装飾オーバーレイ＋全体色調＋既定字幕が同時適用される
    const cinemaApplied = await scenePresetsStoreActions.applyScenePreset({
      projectId: project.id,
      presetId: "builtin_scene_cinemascope_dramatic",
      mediaAssetIds: [addedMedia.addedAssets[3].id],
      insertAtMs: 9000,
      durationMs: 4000,
      applySubtitleDefault: true,
    });
    expect(cinemaApplied).not.toBeNull();
    expect(cinemaApplied?.overlayAssetPath).toContain("builtin_scene_cinemascope_dramatic");
    expect(cinemaApplied?.adjustmentClipId).toBeTruthy();
    expect(cinemaApplied?.subtitleDefaultApplied).toBe(true);

    // パネルUIに現在のプロジェクトメディアプールが選択肢として描画される
    const panelHtml = renderToStaticMarkup(
      createElement(SceneCompositionPresetsPanel, {
        projectIdOverride: project.id,
        mediaPoolOverride: addedMedia.addedAssets,
        timelineOverride: updatedTimeline,
      }),
    );
    expect(panelHtml).toContain("swap_photo_1.png");
    expect(panelHtml).toContain("タイムラインへ一括展開");
  });

  it("シナリオ 4: 字幕トラックの既定デザイン設定がトラック既定スタイルおよび既存字幕へ一括反映され、SubtitleInspectorTab にも表示される", async () => {
    const studioClient = createBrowserStudioClient();
    const bridge = getStudioSessionBridgeForClient(studioClient);
    setActiveStudioSessionBridge(bridge);

    const project = await studioClient.createProject({
      name: "字幕既定デザインテスト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });
    let timeline = await studioClient.getTimeline(project.id);
    const subTrack = timeline.tracks.find((t) => t.kind === "subtitle");
    if (!subTrack) {
      throw new Error("Expected initial subtitle track");
    }
    timeline = await studioClient.upsertSubtitleCue({
      projectId: project.id,
      trackId: subTrack.id,
      cue: {
        id: "cue_1",
        startMs: 500,
        endMs: 2500,
        text: "最初の字幕テスト",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });
    timeline = await studioClient.upsertSubtitleCue({
      projectId: project.id,
      trackId: subTrack.id,
      cue: {
        id: "cue_2",
        startMs: 2600,
        endMs: 4600,
        text: "2番目の字幕テスト",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });

    // 1. まず既定デザインのみ更新（既存字幕は維持）
    const defaultOnly = await scenePresetsStoreActions.applySubtitleDefault({
      projectId: project.id,
      presetId: "builtin_subtitle_cinematic_thin",
      trackId: subTrack.id,
      applyToExistingCues: false,
    });
    expect(defaultOnly).not.toBeNull();
    expect(defaultOnly?.updatedCueCount).toBe(0);
    expect(defaultOnly?.style.fontWeight).toBe(300);

    const tlAfterDefault = await studioClient.getTimeline(project.id);
    const subAfterDefault = tlAfterDefault.tracks.find((t) => t.id === subTrack.id);
    expect(subAfterDefault?.defaultSubtitleStyle?.fontWeight).toBe(300);
    expect(subAfterDefault?.subtitleCues[0].style.fontWeight).toBe(
      DEFAULT_SUBTITLE_STYLE.fontWeight,
    );

    // 2. 既存字幕へも一括反映して「強調ボックス」を適用
    const batchApplied = await scenePresetsStoreActions.applySubtitleDefault({
      projectId: project.id,
      presetId: "builtin_subtitle_emphasis_box",
      trackId: subTrack.id,
      applyToExistingCues: true,
    });
    expect(batchApplied).not.toBeNull();
    expect(batchApplied?.updatedCueCount).toBe(2);

    const tlAfterBatch = await studioClient.getTimeline(project.id);
    const subAfterBatch = tlAfterBatch.tracks.find((t) => t.id === subTrack.id);
    expect(subAfterBatch?.defaultSubtitleStyle?.fontWeight).toBe(batchApplied?.style.fontWeight);
    expect(subAfterBatch?.subtitleCues[0].style.backgroundHex).toBe(
      batchApplied?.style.backgroundHex,
    );
    expect(subAfterBatch?.subtitleCues[1].style.backgroundHex).toBe(
      batchApplied?.style.backgroundHex,
    );

    // 3. SubtitleInspectorTab にコンパクトな「字幕トラック既定デザイン」バーが描画される
    const fakeStudio = {
      project,
      timeline: tlAfterBatch,
      playheadMs: 1000,
      monitorAspectId: "landscape_16_9",
      selectedSubtitleCueId: "cue_1",
      setSelectedSubtitleCueId: vi.fn(),
      upsertSubtitleCue: vi.fn(),
      removeSubtitleCue: vi.fn(),
      importSubtitlesSrt: vi.fn(),
      exportSubtitlesSrt: vi.fn(),
      addTrack: vi.fn(),
    } as unknown as Parameters<typeof SubtitleInspectorTab>[0]["studio"];

    const subTabHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio: fakeStudio }),
    );
    expect(subTabHtml).toContain('data-testid="subtitle-track-default-bar"');
    expect(subTabHtml).toContain("字幕トラック既定デザイン");
    expect(subTabHtml).toContain('data-testid="subtitle-track-default-badge"');
    expect(subTabHtml).toContain("既存字幕へも一括反映");
  });

  it("シナリオ 5: 全画面クリップを重ねたタイムライン取り込みシーン構成でも SVG プレビューのスロット名・Z順ピルが互いに重ならない (Issue #425)", () => {
    const stackedPreset = {
      slots: [
        {
          slotKey: "slot_v1",
          label: "clip-v1.png",
          zOrder: 0,
          startOffsetMs: 0,
          acceptedKinds: ["image" as const, "video" as const],
          posX: 0,
          posY: 0,
          scale: 1,
          rotation: 0,
          opacity: 1,
          keyframes: [],
          effects: [],
        },
        {
          slotKey: "slot_v2",
          label: "clip-v2.png",
          zOrder: 1,
          startOffsetMs: 0,
          acceptedKinds: ["image" as const, "video" as const],
          posX: 0,
          posY: 0,
          scale: 1,
          rotation: 0,
          opacity: 1,
          keyframes: [],
          effects: [],
        },
        {
          slotKey: "slot_v3",
          label: "title-overlay.png",
          zOrder: 2,
          startOffsetMs: 0,
          acceptedKinds: ["image" as const],
          posX: 0,
          posY: 0,
          scale: 1,
          rotation: 0,
          opacity: 1,
          keyframes: [],
          effects: [],
        },
      ],
      overlays: [],
      sceneColorGrade: undefined,
      subtitleDefault: undefined,
    };

    const sorted = stackedPreset.slots.map((slot, index) => ({ slot, index }));
    const assertZeroOverlap = (boxes: ReturnType<typeof computeSlotPreviewLabelLayouts>) => {
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i];
          const b = boxes[j];
          const overlaps = !(
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y
          );
          expect(overlaps).toBe(false);
        }
      }
    };

    // 1. フルサイズプレビュー (320x180) とコンパクトプレビュー (128x72) の両方で完全非重複
    const fullLayouts = computeSlotPreviewLabelLayouts(sorted, 320, 180, false);
    expect(fullLayouts).toHaveLength(3);
    assertZeroOverlap(fullLayouts);
    expect(fullLayouts[1].y).toBeGreaterThanOrEqual(fullLayouts[0].y + fullLayouts[0].height);
    expect(fullLayouts[2].y).toBeGreaterThanOrEqual(fullLayouts[1].y + fullLayouts[1].height);

    const compactLayouts = computeSlotPreviewLabelLayouts(sorted, 128, 72, true);
    expect(compactLayouts).toHaveLength(3);
    assertZeroOverlap(compactLayouts);

    // 2. 実 SVG 描画にも全スロット名・Z順・data-slot-label-pill が出力される
    const svgHtml = renderToStaticMarkup(
      createElement(SceneLayoutSvgPreview, { preset: stackedPreset }),
    );
    expect(svgHtml).toContain('data-slot-label-pill="slot_v1"');
    expect(svgHtml).toContain('data-slot-label-pill="slot_v2"');
    expect(svgHtml).toContain('data-slot-label-pill="slot_v3"');
    expect(svgHtml).toContain("clip-v1.png");
    expect(svgHtml).toContain("clip-v2.png");
    expect(svgHtml).toContain("title-overlay…");
  });
});
