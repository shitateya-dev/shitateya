import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { applyCreativePresetToStudio, type StudioStateController } from "../app/useStudioState";
import { applyToneCurvePreset, createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import {
  createTauriPhotoRetouchBridge,
  type PhotoRetouchCommandsBackend,
  toCanvasSelectionDto,
  toLayerBrushStrokeDto,
  toProjectToneCurveDto,
} from "../features/photo/photoLayerCommands";
import { getPhotoProState, photoProActions } from "../features/photo/photoProStore";
import { createSampledColor } from "../features/photo/selectionGeometry";
import {
  findBuiltinPreset,
  getPresetLibraryState,
  PresetsStudioPanel,
  presetStoreActions,
} from "../features/presets";
import {
  createTauriPresetIpcBridge,
  fromPresetDto,
  type PresetCommandsBackend,
  toSaveCustomMacroInput,
} from "../features/presets/tauriPresetBridge";
import {
  type AudioMixerCommandsBackend,
  persistClipAudioMix,
  persistTrackAudioMix,
} from "../features/timeline/AudioMixerPanel";
import { TopBar } from "../features/topbar/TopBar";
import type {
  CreativePresetDto_Serialize,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize | null,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.2",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1920,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: project.filePath ?? null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project.id,
      lastRevision: project.revision,
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: false,
    setExportModalOpen: noop,
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    lastExportSummary: null,
    activeTool: "select",
    setActiveTool: noop,
    zoom: 1,
    setZoom: noop,
    fitMode: true,
    setFitMode: noop,
    zoomIn: noop,
    zoomOut: noop,
    zoomFit: noop,
    zoomActual: noop,
    showSafeGuides: false,
    setShowSafeGuides: noop,
    showRulers: true,
    setShowRulers: noop,
    compareBefore: false,
    setCompareBefore: noop,
    docksHidden: false,
    setDocksHidden: noop,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    histogram: null,
    setHistogram: noop,
    cursorInfo: null,
    setCursorInfo: noop,
    loadedImages: new Map(),
    timelineTool: "select",
    setTimelineTool: noop,
    snapEnabled: true,
    setSnapEnabled: noop,
    playheadMs: 0,
    setPlayheadMs: noop,
    isPlaying: false,
    setIsPlaying: noop,
    togglePlayback: noop,
    stepFrames: noop,
    loopPlayback: true,
    setLoopPlayback: noop,
    timelineZoom: 1,
    setTimelineZoom: noop,
    monitorAspectId: "landscape_16_9",
    setMonitorAspectId: noop,
    previewScale: "half",
    setPreviewScale: noop,
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: [],
    mediaPool: [],
    mediaThumbUrls: new Map(),
    compactDrawer: "inspector",
    setCompactDrawer: noop,
    createNewProject: asyncNoop,
    openProject: asyncNoop,
    openExistingProject: asyncNoop,
    saveProject: asyncNoop,
    saveProjectAs: asyncNoop,
    saveCurrentProject: asyncNoop,
    switchWorkspace: asyncNoop,
    addMediaAssetsViaDialog: asyncNoop,
    addMediaAssetsFromPaths: asyncNoop,
    addMediaAssetsFromFiles: asyncNoop,
    removeMediaAsset: asyncNoop,
    addImageFromFile: asyncNoop,
    addImageViaDialog: asyncNoop,
    addLayerOfKind: asyncNoop,
    importPsdViaDialog: asyncNoop,
    importPsdFromFile: asyncNoop,
    updateLayer: asyncNoop,
    moveLayerOrder: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    applyCrop: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    exportPhotoImage: async () => null,
    addMediaItemToTimeline: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    addTrack: asyncNoop,
    toggleTrackMute: noop,
    toggleTrackSolo: noop,
    toggleTrackVisible: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitTimelineClip: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeTimelineClip: asyncNoop,
    removeSelectedTimelineClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertDuckingRule: asyncNoop,
    setAudioMixPreset: asyncNoop,
    upsertSubtitleCue: asyncNoop,
    removeSubtitleCue: asyncNoop,
    importSubtitlesSrt: asyncNoop,
    exportSubtitlesSrt: async () => null,
    exportTimelineVideo: async () => null,
    ...overrides,
  };
}

afterEach(() => {
  presetStoreActions.resetPresetStore();
  photoProActions.resetPhotoProState();
});

describe("スタジオ統一プリセット＆独自マクロ UI 統合配線・Tauri IPC 実接続シナリオ (Issue #29・#24・#27)", () => {
  it("シナリオ 1: TopBar のプリセット/マクロトグルボタン開閉と Photo/Timeline 双方でのスタジオパネル統合表示", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Studio_Presets_TopBar",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    // 閉じた状態: ワークスペースタブ横にプロ仕様の「プリセット / マクロ」トグルとショートカット Shift+P が表示される
    const closedTopBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: buildMockStudioController(project, timeline, {
          workspace: "photo",
          presetsPanelOpen: false,
        }),
      }),
    );
    expect(closedTopBarHtml).toContain('data-testid="topbar-presets-toggle"');
    expect(closedTopBarHtml).toContain('aria-pressed="false"');
    expect(closedTopBarHtml).toContain("プリセット / マクロ");
    expect(closedTopBarHtml).toContain('title="プリセット / マクロ (Shift+P)"');

    // 開いた状態（Timeline 側でも同一の 1 クリック開閉導線が有効）
    const openTopBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: buildMockStudioController(project, timeline, {
          workspace: "timeline",
          presetsPanelOpen: true,
        }),
      }),
    );
    expect(openTopBarHtml).toContain('aria-pressed="true"');

    // PresetsStudioPanel 内に 35 種ブラウザ・SVG 3 次ベジェ曲線エディタ・独自マクロ保存が統合描画される
    const studioPanelHtml = renderToStaticMarkup(createElement(PresetsStudioPanel));
    expect(studioPanelHtml).toContain('data-testid="presets-studio-panel"');
    expect(studioPanelHtml).toContain('data-testid="presets-browser-panel"');
    expect(studioPanelHtml).toContain('data-testid="preset-tuner-panel"');
    expect(studioPanelHtml).toContain('data-testid="bezier-curve-editor"');
    expect(studioPanelHtml).toContain("標準 35");
  });

  it("シナリオ 2: 35 種プリセット分解適用→ベジェ曲線チューニング→独自マクロ保存→Photo/Timeline 双方への実反映", async () => {
    const client = createBrowserStudioClient();
    let project = await client.createProject({
      name: "Presets_Photo_Timeline_Apply",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    project = await client.addLayer({
      projectId: project.id,
      name: "メイン写真",
      kind: "image",
      sourcePath: "/samples/hero.png",
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/samples/clip_a.mp4", "/samples/bgm.mp3"],
    });
    project = added.project;
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 4000 }],
      placementMode: "append",
    });
    const v1Clip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(v1Clip).toBeDefined();
    if (!v1Clip) return;

    // 1. Photo ワークスペースで色調ルック（シネマティック暖色）を適用 → マスター色調へ即反映
    const warmLook = findBuiltinPreset("builtin_look_cinematic_warm");
    expect(warmLook).not.toBeNull();
    if (!warmLook) return;
    const photoLookRes = await applyCreativePresetToStudio(warmLook, {
      client,
      project,
      timeline,
      workspace: "photo",
      selectedTrackId: null,
      selectedClipId: null,
      selectedSubtitleCueId: null,
      playheadMs: 0,
    });
    project = photoLookRes.project;
    expect(project.masterAdjustment.temperature).toBeCloseTo(0.26, 2);
    expect(project.masterAdjustment.contrast).toBeCloseTo(0.24, 2);
    expect(project.masterAdjustment.vignette).toBeCloseTo(0.22, 2);

    // 2. Photo ワークスペースでシネスコ 2.35:1 クロップ＋ポラロイド枠エフェクトを適用
    const scopePreset = findBuiltinPreset("builtin_mask_cinemascope_235");
    expect(scopePreset).not.toBeNull();
    if (!scopePreset) return;
    const photoCropRes = await applyCreativePresetToStudio(scopePreset, {
      client,
      project,
      timeline,
      workspace: "photo",
      selectedTrackId: null,
      selectedClipId: null,
      selectedSubtitleCueId: null,
      playheadMs: 0,
    });
    project = photoCropRes.project;
    expect(project.crop).not.toBeNull();
    expect(project.crop?.width).toBe(1920);
    expect(project.crop?.height).toBe(Math.round(1080 * 0.76));

    const polaroidPreset = findBuiltinPreset("builtin_effect_polaroid_frame");
    expect(polaroidPreset).not.toBeNull();
    if (!polaroidPreset) return;
    const polaroidRes = await applyCreativePresetToStudio(polaroidPreset, {
      client,
      project,
      timeline,
      workspace: "photo",
      selectedTrackId: null,
      selectedClipId: null,
      selectedSubtitleCueId: null,
      playheadMs: 0,
    });
    expect(polaroidRes.appliedPhotoEffects.map((e) => e.effect.type)).toEqual([
      "stroke",
      "drop_shadow",
    ]);

    // 3. ホイップズームインを 3 次ベジェ曲線＋パラメータ分解チューニング → 独自マクロ保存 → Timeline 選択クリップへ適用
    presetStoreActions.selectPreset("builtin_transition_whip_zoom_in");
    presetStoreActions.updateDraftDuration(280);
    presetStoreActions.updateDraftCurve({ x1: 0.92, y1: 0, x2: 0.1, y2: 1.08 });
    const draft = getPresetLibraryState().draftPreset;
    const peakParam = draft.parameters.peak_zoom;
    if (peakParam?.kind === "range") {
      presetStoreActions.updateDraftParameter("peak_zoom", { ...peakParam, value: 3.6 });
    }
    const savedMacro = presetStoreActions.saveDraftAsCustomMacro({
      id: "macro_whip_hook_280",
      name: "サビ前 280ms ホイップズーム",
      category: "transition",
      tags: ["custom", "hook"],
    });
    expect(savedMacro.ok).toBe(true);
    if (!savedMacro.ok) return;

    const tlWhipRes = await applyCreativePresetToStudio(savedMacro.value, {
      client,
      project,
      timeline,
      workspace: "timeline",
      selectedTrackId: "v1",
      selectedClipId: v1Clip.id,
      selectedSubtitleCueId: null,
      playheadMs: 500,
    });
    expect(tlWhipRes.timeline).not.toBeNull();
    if (!tlWhipRes.timeline) return;
    timeline = tlWhipRes.timeline;

    const updatedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(updatedClip?.transitionIn?.durationMs).toBe(280);
    expect(updatedClip?.keyframes.length).toBeGreaterThanOrEqual(3);
    expect(updatedClip?.keyframes.some((kf) => kf.property === "zoom" && kf.value === 3.6)).toBe(
      true,
    );
    expect(updatedClip?.effects.some((fx) => fx.kind === "gaussian_blur")).toBe(true);
    expect(updatedClip?.effects.some((fx) => fx.kind === "glow")).toBe(true);

    // 4. Timeline モードで色調ルック（暗所救済）適用 → 選択クリップ色調へ反映
    const rescueLook = findBuiltinPreset("builtin_look_bright_vivid_rescue");
    expect(rescueLook).not.toBeNull();
    if (!rescueLook) return;
    const tlLookRes = await applyCreativePresetToStudio(rescueLook, {
      client,
      project,
      timeline,
      workspace: "timeline",
      selectedTrackId: "v1",
      selectedClipId: v1Clip.id,
      selectedSubtitleCueId: null,
      playheadMs: 500,
    });
    timeline = tlLookRes.timeline ?? timeline;
    const gradedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(gradedClip?.adjustment.exposure).toBeCloseTo(0.65, 2);
    expect(gradedClip?.adjustment.shadows).toBeCloseTo(0.45, 2);
    expect(gradedClip?.adjustment.saturation).toBeCloseTo(0.22, 2);

    // 5. 字幕スタイルプリセット適用（新規生成 → 選択中字幕のスタイル上書き）
    const emphasisSub = findBuiltinPreset("builtin_subtitle_emphasis_box");
    const topSub = findBuiltinPreset("builtin_subtitle_top_highlight");
    expect(emphasisSub).not.toBeNull();
    expect(topSub).not.toBeNull();
    if (!emphasisSub || !topSub) return;

    const subCreateRes = await applyCreativePresetToStudio(emphasisSub, {
      client,
      project,
      timeline,
      workspace: "timeline",
      selectedTrackId: "v1",
      selectedClipId: v1Clip.id,
      selectedSubtitleCueId: null,
      playheadMs: 1200,
    });
    timeline = subCreateRes.timeline ?? timeline;
    const createdCueId = subCreateRes.selectedSubtitleCueId;
    expect(createdCueId).not.toBeNull();
    const subTrackAfterCreate = timeline.tracks.find((t) => t.kind === "subtitle");
    expect(subTrackAfterCreate?.subtitleCues).toHaveLength(1);
    expect(subTrackAfterCreate?.subtitleCues[0].style.colorHex).toBe("#ffd447");
    expect(subTrackAfterCreate?.subtitleCues[0].style.animation).toBe("pop");

    const subUpdateRes = await applyCreativePresetToStudio(topSub, {
      client,
      project,
      timeline,
      workspace: "timeline",
      selectedTrackId: "v1",
      selectedClipId: v1Clip.id,
      selectedSubtitleCueId: createdCueId,
      playheadMs: 1200,
    });
    timeline = subUpdateRes.timeline ?? timeline;
    const subTrackAfterUpdate = timeline.tracks.find((t) => t.kind === "subtitle");
    expect(subTrackAfterUpdate?.subtitleCues).toHaveLength(1);
    expect(subTrackAfterUpdate?.subtitleCues[0].style.position).toBe("top");
    expect(subTrackAfterUpdate?.subtitleCues[0].style.animation).toBe("slide_up");

    // 6. 音響ミックスプリセット適用 → setAudioMixPreset + ダッキングルール + トラックゲイン反映
    const voiceDuckPreset = findBuiltinPreset("builtin_audio_voice_ducking");
    const cinematicAudioPreset = findBuiltinPreset("builtin_audio_cinematic_balance");
    expect(voiceDuckPreset).not.toBeNull();
    expect(cinematicAudioPreset).not.toBeNull();
    if (!voiceDuckPreset || !cinematicAudioPreset) return;

    const audioDuckRes = await applyCreativePresetToStudio(voiceDuckPreset, {
      client,
      project,
      timeline,
      workspace: "timeline",
      selectedTrackId: "v1",
      selectedClipId: v1Clip.id,
      selectedSubtitleCueId: createdCueId,
      playheadMs: 1200,
    });
    timeline = audioDuckRes.timeline ?? timeline;
    expect(timeline.activeMixPreset).toBe("full_mix");
    expect(timeline.duckingRules.some((r) => r.attenuationDb === -12 && r.attackMs === 120)).toBe(
      true,
    );

    const audioBalRes = await applyCreativePresetToStudio(cinematicAudioPreset, {
      client,
      project,
      timeline,
      workspace: "timeline",
      selectedTrackId: "v1",
      selectedClipId: v1Clip.id,
      selectedSubtitleCueId: createdCueId,
      playheadMs: 1200,
    });
    timeline = audioBalRes.timeline ?? timeline;
    expect(timeline.tracks.find((t) => t.id === "a_bgm")?.gainDb).toBe(-6);
    expect(timeline.tracks.find((t) => t.id === "a_ambient")?.gainDb).toBe(-16);
  });

  it("シナリオ 3: tauriPresetBridge による Tauri IPC 実接続（一覧同期・独自マクロ保存/上書き・複製・削除・JSON 入出力）", async () => {
    const persisted = new Map<string, CreativePresetDto_Serialize>();
    const sampleDto: CreativePresetDto_Serialize = {
      id: "macro_rust_persisted",
      name: "Rust 永続化済みマクロ",
      category: "macro",
      isBuiltin: false,
      tags: ["custom", "rust"],
      description: "ディスクから読み込まれた独自マクロ",
      durationMs: 360,
      curve: { x1: 0.85, y1: 0, x2: 0.15, y2: 1 },
      parameters: {
        peak_zoom: { kind: "range", value: 3.2, min: 1.1, max: 6.0, step: 0.1, unit: "x" },
      },
      keyframes: [
        {
          property: "zoom",
          normalizedTime: 0.5,
          value: 3.2,
          curve: { x1: 0.85, y1: 0, x2: 0.15, y2: 1 },
        },
      ],
      effects: [
        {
          kind: "gaussian_blur",
          enabled: true,
          intensity: 14,
          colorHex: undefined,
          secondary: 0.5,
          params: {},
        },
      ],
      colorGrade: null,
      cropMask: null,
      subtitleStyle: null,
      sourcePresetIds: ["builtin_transition_whip_zoom_in"],
    };
    persisted.set(sampleDto.id, sampleDto);

    const backend: PresetCommandsBackend = {
      listPresets: vi.fn(async () => Array.from(persisted.values())),
      saveCustomMacro: vi.fn(async (input) => {
        if (persisted.has(input.macroInput.id)) {
          throw new Error("already exists");
        }
        const created: CreativePresetDto_Serialize = {
          id: input.macroInput.id,
          name: input.macroInput.name,
          category: input.macroInput.category ?? "macro",
          isBuiltin: false,
          tags: input.macroInput.tags ?? [],
          description: input.macroInput.description ?? "",
          durationMs: input.macroInput.durationMs ?? null,
          curve: input.macroInput.curve ?? { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
          parameters: {},
          keyframes: [],
          effects: [],
          colorGrade: input.macroInput.colorGrade ?? null,
          cropMask: null,
          subtitleStyle: input.macroInput.subtitleStyle ?? null,
          sourcePresetIds: [],
        };
        persisted.set(created.id, created);
        return created;
      }),
      duplicatePreset: vi.fn(async (input) => {
        const src = persisted.get(input.sourceId) ?? sampleDto;
        const copy: CreativePresetDto_Serialize = {
          ...src,
          id: input.newId,
          name: input.newName ?? `${src.name} (コピー)`,
          isBuiltin: false,
        };
        persisted.set(copy.id, copy);
        return copy;
      }),
      deletePreset: vi.fn(async (input) => {
        persisted.delete(input.id);
        return null;
      }),
      exportPresetJson: vi.fn(async (input) =>
        JSON.stringify(fromPresetDto(persisted.get(input.id) ?? sampleDto)),
      ),
      importPresetJson: vi.fn(async (input) => {
        const parsed = JSON.parse(input.rawJson) as { id: string; name: string };
        const id = input.overrideId ?? parsed.id;
        const next: CreativePresetDto_Serialize = {
          ...sampleDto,
          id,
          name: parsed.name,
          isBuiltin: false,
        };
        persisted.set(id, next);
        return next;
      }),
    };

    const bridge = createTauriPresetIpcBridge(backend);
    presetStoreActions.setIpcBridge(bridge);

    // 1. listPresets 同期（camelCase DTO -> snake_case CreativePreset）
    await presetStoreActions.syncFromIpcBridge();
    const synced = presetStoreActions.getPreset("macro_rust_persisted");
    expect(synced).not.toBeNull();
    expect(synced?.duration_ms).toBe(360);
    expect(synced?.keyframes[0].normalized_time).toBe(0.5);

    // 2. 新規マクロ保存時は basePresetIds: [] で saveCustomMacro を呼ぶ（重複合成防止）
    presetStoreActions.selectPreset("builtin_transition_whip_zoom_in");
    presetStoreActions.updateDraftDuration(240);
    const createdRes = presetStoreActions.saveDraftAsCustomMacro({
      id: "macro_new_ipc_test",
      name: "新規 IPC 保存マクロ",
    });
    expect(createdRes.ok).toBe(true);
    if (!createdRes.ok) return;
    const macroInput = toSaveCustomMacroInput(createdRes.value);
    expect(macroInput.basePresetIds).toEqual([]);
    expect(macroInput.macroInput.durationMs).toBe(240);
    expect(backend.saveCustomMacro).toHaveBeenCalledTimes(1);

    // 3. 既存マクロ上書き保存時は importPresetJson(overwrite: true) へフォールバック永続化
    presetStoreActions.updateDraftDuration(300);
    const updatedRes = presetStoreActions.updateSelectedCustomMacro();
    expect(updatedRes.ok).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(backend.importPresetJson).toHaveBeenCalledWith(
      expect.objectContaining({
        overrideId: "macro_new_ipc_test",
        overwrite: true,
      }),
    );

    // 4. 複製・JSON 書出・削除がすべて Tauri IPC へ配線される
    const dupRes = presetStoreActions.duplicatePreset("macro_new_ipc_test", {
      newId: "macro_new_ipc_copy",
      newName: "複製テスト",
    });
    expect(dupRes.ok).toBe(true);
    expect(backend.duplicatePreset).toHaveBeenCalledWith({
      sourceId: "macro_new_ipc_test",
      newId: "macro_new_ipc_copy",
      newName: "複製テスト",
    });

    const exportedFromIpc = await bridge.exportPresetJson?.("macro_new_ipc_copy");
    expect(exportedFromIpc).toContain("macro_new_ipc_copy");

    const delRes = presetStoreActions.deletePreset("macro_new_ipc_copy");
    expect(delRes.ok).toBe(true);
    expect(backend.deletePreset).toHaveBeenCalledWith({ id: "macro_new_ipc_copy" });
  });

  it("シナリオ 4: AudioMixerPanel と Photo レタッチの Tauri 実 IPC 永続反映＋ブラウザ安全なフォールバック", async () => {
    const client = createBrowserStudioClient();
    let project = await client.createProject({
      name: "Tauri_Audio_Retouch_Wiring",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    project = await client.addLayer({
      projectId: project.id,
      name: "レタッチ対象",
      kind: "image",
      sourcePath: "/samples/retouch.png",
    });
    const layerId = project.layers[0].id;
    const timeline = await client.getTimeline(project.id);

    // 1. AudioMixerPanel: Tauri 実環境では commands.setTrackAudioMix / setClipAudioMix を実行
    const audioBackend: AudioMixerCommandsBackend = {
      setTrackAudioMix: vi.fn(async () => timeline),
      setClipAudioMix: vi.fn(async () => timeline),
    };
    const tauriStudio = buildMockStudioController(project, timeline, {
      clientMode: "tauri",
    });
    await persistTrackAudioMix(tauriStudio, "a_bgm", -4.5, -0.35, audioBackend);
    expect(audioBackend.setTrackAudioMix).toHaveBeenCalledWith({
      projectId: project.id,
      trackId: "a_bgm",
      gainDb: -4.5,
      pan: -0.35,
    });
    await persistClipAudioMix(tauriStudio, "clip_audio_1", -2.0, 450, 700, audioBackend);
    expect(audioBackend.setClipAudioMix).toHaveBeenCalledWith({
      projectId: project.id,
      clipId: "clip_audio_1",
      audioGainDb: -2.0,
      fadeInMs: 450,
      fadeOutMs: 700,
    });

    // 2. Photo レタッチ DTO 変換精度（トーンカーブ 0..255 -> 0..1 正規化、選択範囲 rect -> rectangle、ブラシ brush -> paint）
    const sCurve = applyToneCurvePreset(createDefaultToneCurve(), "rgb", "s_contrast");
    const curveDto = toProjectToneCurveDto(sCurve);
    expect(curveDto.rgb[0]).toEqual({ x: 0, y: 0 });
    expect(curveDto.rgb[curveDto.rgb.length - 1]).toEqual({ x: 1, y: 1 });
    expect(curveDto.rgb.every((pt) => (pt.x ?? -1) >= 0 && (pt.x ?? 2) <= 1)).toBe(true);

    const selDto = toCanvasSelectionDto(
      { shape: "rect", x: 100, y: 120, width: 500, height: 300, featherPx: 8 },
      { width: 1920, height: 1080 },
    );
    expect(selDto).toEqual({
      shape: "rectangle",
      x: 100,
      y: 120,
      width: 500,
      height: 300,
      featherPx: 8,
      inverted: false,
    });

    const strokeDto = toLayerBrushStrokeDto({
      id: "stroke_1",
      mode: "brush",
      colorHex: "#4B8DF8",
      radiusPx: 24,
      opacity: 0.85,
      hardness: 0.65,
      points: [
        { x: 200, y: 200 },
        { x: 260, y: 240 },
      ],
      clipSelection: null,
    });
    expect(strokeDto.mode).toBe("paint");
    expect(strokeDto.colorHex).toBe("#4b8df8");
    expect(strokeDto.points).toHaveLength(2);

    // 3. photoProStore 経由で Tauri 実環境時に自動永続化＆スポイト実ピクセル同期
    const retouchBackend: PhotoRetouchCommandsBackend = {
      setToneCurve: vi.fn(async () => ({ ...project, revision: project.revision + 1 })),
      setSelection: vi.fn(async () => ({ ...project, revision: project.revision + 2 })),
      clearSelection: vi.fn(async () => ({ ...project, revision: project.revision + 3 })),
      appendLayerBrushStroke: vi.fn(async () => ({ ...project, revision: project.revision + 4 })),
      clearLayerBrushStrokes: vi.fn(async () => ({ ...project, revision: project.revision + 5 })),
      samplePhotoPixel: vi.fn(async (input) => ({
        x: input.x,
        y: input.y,
        r: 220,
        g: 145,
        b: 88,
        a: 255,
        hex: "#dc9158",
      })),
    };
    photoProActions.setRetouchIpcBridge(createTauriPhotoRetouchBridge(retouchBackend));
    photoProActions.setRetouchSyncContext({
      enabled: true,
      projectId: project.id,
      selectedLayerId: layerId,
      canvasWidth: 1920,
      canvasHeight: 1080,
    });

    photoProActions.setToneCurve(sCurve);
    photoProActions.setSelection({
      shape: "ellipse",
      x: 320,
      y: 180,
      width: 400,
      height: 400,
      featherPx: 12,
    });
    photoProActions.appendBrushStroke({
      id: "stroke_mask_1",
      mode: "mask_hide",
      colorHex: "#000000",
      radiusPx: 30,
      opacity: 0.9,
      hardness: 0.5,
      points: [{ x: 400, y: 300 }],
      clipSelection: null,
    });
    photoProActions.setSampledColor(createSampledColor(500, 360, 10, 20, 30, 255));
    await Promise.resolve();
    await Promise.resolve();

    expect(retouchBackend.setToneCurve).toHaveBeenCalledTimes(1);
    expect(retouchBackend.setSelection).toHaveBeenCalledTimes(1);
    expect(retouchBackend.appendLayerBrushStroke).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: project.id, layerId }),
    );
    expect(retouchBackend.samplePhotoPixel).toHaveBeenCalledWith({
      projectId: project.id,
      x: 500,
      y: 360,
    });
    // Rust レンダリング結果の実ピクセル値へ同期される（無限ループなし）
    expect(getPhotoProState().sampledColor?.hex).toBe("#DC9158");

    photoProActions.clearSelection();
    photoProActions.clearBrushStrokes();
    expect(retouchBackend.clearSelection).toHaveBeenCalledTimes(1);
    expect(retouchBackend.clearLayerBrushStrokes).toHaveBeenCalledTimes(1);

    // 4. ブラウザフォールバック時（enabled: false）は Tauri コマンドを一切呼ばず安全に動作
    photoProActions.setRetouchSyncContext({
      enabled: false,
      projectId: project.id,
      selectedLayerId: layerId,
      canvasWidth: 1920,
      canvasHeight: 1080,
    });
    photoProActions.resetToneCurve();
    expect(retouchBackend.setToneCurve).toHaveBeenCalledTimes(1);
  });
});
