import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  clipColorMatchActions,
  getClipColorMatchStoreState,
  resolveClipColorMatchWipe,
} from "../features/color/clipColorMatchStore";
import {
  clipLutActions,
  getClipLutStoreState,
  resolveClipLutGrading,
} from "../features/color/clipLutStore";
import { buildColorMatchTestPlate } from "../features/color/colorMatchEngine";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import {
  createColorGradeClipboard,
  mapWheelsToClipAdjustment,
  type ThreeWayColorWheels,
} from "../features/timeline/colorWheelsModel";
import {
  applyGradeRecipeToClip,
  applyGradeRecipeToTimelineTrack,
  BUILTIN_POWER_GRADES,
  DEFAULT_GRADE_PASTE_MASK,
  deletePowerGradeStill,
  duplicatePowerGradeStill,
  extractGradeRecipeFromClip,
  extractGradeRecipeFromClipboard,
  type GradePasteMask,
  grabStillFromClip,
  loadPowerGrades,
  POWER_GRADES_STORAGE_KEY,
  parsePowerGradesJson,
  powerGradesStoreActions,
  savePowerGrades,
  serializePowerGradesJson,
} from "../features/timeline/powerGradesEngine";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.12",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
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
    selectedTrackId: "v1",
    selectedClipId: timeline.tracks.find((t) => t.id === "v1")?.clips[0]?.id ?? null,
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

describe("Issue #25: DaVinci PowerGrades ギャラリー・選択貼り付け・トラック一括適用シナリオ", () => {
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    powerGradesStoreActions.resetPowerGradesState({ clearStorage: true });
    clipLutActions.resetClipLutState({ clearStorage: true });
    clipColorMatchActions.resetClipColorMatchState({ clearStorage: true });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ 1: クリップ A で 3 連カラーホイールと 3D LUT を仕上げてスチル保存し、再読込永続化と JSON 書き出し・再読み込みで完全復元できる", async () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    powerGradesStoreActions.resetPowerGradesState({ clearStorage: true, storage });
    clipLutActions.resetClipLutState({ clearStorage: true });

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "PowerGrades_Still_Persistence",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/scene01_a_cam.mp4"],
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: added.addedAssets.map((asset) => ({
        assetId: asset.id,
        name: "Scene01_A",
        durationMs: 4500,
      })),
    });

    const clipA = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(clipA).toBeDefined();
    if (!clipA) return;

    // 1. クリップ A に 3 連カラーホイール (Lift / Gamma / Gain) と 3D LUT を設定
    const wheelsA: ThreeWayColorWheels = {
      lift: { x: -0.38, y: -0.05, luma: -0.16 },
      gamma: { x: 0.16, y: 0.04, luma: 0.08 },
      gain: { x: 0.42, y: 0.09, luma: 0.22 },
    };
    const mappedAdjA = {
      ...mapWheelsToClipAdjustment(wheelsA),
      saturation: 0.18,
    };
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: clipA.id,
      adjustment: mappedAdjA,
    });
    clipLutActions.setClipLutGrading(clipA.id, {
      selectedLutId: "kodak-2383",
      intensity: 0.75,
      bypassed: false,
    });

    const gradedClipA = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(gradedClipA).toBeDefined();
    if (!gradedClipA) return;

    // 2. スチル保存 (Grab Still) して永続化ストレージへ保存
    const grabbedStill = grabStillFromClip("CM本番・基準ルック", "cinema", gradedClipA, {
      wheels: wheelsA,
      lutGrading: resolveClipLutGrading(getClipLutStoreState(), gradedClipA.id),
      colorMatch: resolveClipColorMatchWipe(getClipColorMatchStoreState(), gradedClipA.id),
    });
    expect(grabbedStill.builtIn).toBe(false);
    expect(grabbedStill.swatches).toHaveLength(3);
    expect(grabbedStill.swatches[0]).toMatch(/^#[0-9a-f]{6}$/);
    expect(grabbedStill.recipe.lut).toEqual({
      lutId: "kodak-2383",
      intensity: 0.75,
      bypassed: false,
    });
    expect(grabbedStill.recipe.color.wheels.lift.x).toBeCloseTo(-0.38, 2);

    powerGradesStoreActions.addStill(grabbedStill);
    expect(storage.getItem(POWER_GRADES_STORAGE_KEY)).not.toBeNull();

    // 3. 組み込み 6 種の PowerGrades は削除不可で、複製はカスタムとして作成できる
    const builtInId = BUILTIN_POWER_GRADES[0].id;
    expect(BUILTIN_POWER_GRADES).toHaveLength(6);
    const afterAttemptDelete = deletePowerGradeStill(loadPowerGrades(storage), builtInId);
    expect(afterAttemptDelete.some((s) => s.id === builtInId)).toBe(true);

    const dupResult = duplicatePowerGradeStill(loadPowerGrades(storage), builtInId, "シネマ改");
    expect(dupResult.created).not.toBeNull();
    expect(dupResult.created?.builtIn).toBe(false);
    expect(dupResult.created?.name).toBe("シネマ改");

    // 4. リロード相当（メモリ初期化→localStorage 再読込）でカスタムスチルが復元される
    powerGradesStoreActions.resetPowerGradesState({ clearStorage: false });
    expect(loadPowerGrades(storage).some((s) => s.id === grabbedStill.id)).toBe(true);
    const hydrated = powerGradesStoreActions.hydrateFromStorage(storage);
    const restoredStill = hydrated.stills.find((s) => s.id === grabbedStill.id);
    expect(restoredStill).toBeDefined();
    expect(restoredStill?.name).toBe("CM本番・基準ルック");
    expect(restoredStill?.recipe.lut?.lutId).toBe("kodak-2383");
    expect(restoredStill?.recipe.lut?.intensity).toBe(0.75);
    expect(restoredStill?.recipe.color.saturation).toBe(0.18);

    // 5. JSON 書き出し→別環境への再読み込み（不正 JSON は安全に拒否）
    const exportedJson = serializePowerGradesJson([grabbedStill], { includeBuiltIns: false });
    expect(parsePowerGradesJson("{ broken-json").ok).toBe(false);

    powerGradesStoreActions.resetPowerGradesState({ clearStorage: true, storage });
    expect(loadPowerGrades(storage)).toHaveLength(6);

    const imported = powerGradesStoreActions.importJson(exportedJson);
    expect(imported.ok).toBe(true);
    const reimported = loadPowerGrades(storage).find((s) => s.name === "CM本番・基準ルック");
    expect(reimported).toBeDefined();
    expect(reimported?.recipe.lut?.lutId).toBe("kodak-2383");
    expect(reimported?.recipe.color.wheels.gain.x).toBeCloseTo(0.42, 2);
    expect(savePowerGrades(loadPowerGrades(storage), storage)).toBe(true);

    // 6. TimelineInspector (色調タブ) にカスタムスチルが描画される
    const studioA = buildMockStudioController(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: gradedClipA.id,
    });
    const html = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioA, initialTab: "color" }),
    );
    expect(html).toContain('data-testid="timeline-powergrades-section"');
    expect(html).toContain('data-testid="powergrades-gallery-panel"');
    expect(html).toContain("CM本番・基準ルック");
  });

  it("シナリオ 2: クリップ A の色調をコピーし、ホイール + LUT のみ選択貼り付けしてクリップ B の既存ホワイトバランスを保持する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "PowerGrades_Selective_Paste",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/interview_a.mp4", "/media/interview_b.mp4"],
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: added.addedAssets.map((asset, idx) => ({
        assetId: asset.id,
        name: idx === 0 ? "Interview_A" : "Interview_B",
        durationMs: 4000,
      })),
    });

    const v1Clips = timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    const clipAInitial = v1Clips[0];
    const clipBInitial = v1Clips[1];
    expect(clipAInitial).toBeDefined();
    expect(clipBInitial).toBeDefined();
    if (!clipAInitial || !clipBInitial) return;

    // クリップ A: 強めの暖色ホイール + 高彩度 + warm-golden LUT + 自動 WB
    const wheelsA: ThreeWayColorWheels = {
      lift: { x: -0.25, y: 0.02, luma: -0.2 },
      gamma: { x: 0.3, y: 0.05, luma: 0.14 },
      gain: { x: 0.45, y: 0.08, luma: 0.28 },
    };
    const adjA = {
      ...mapWheelsToClipAdjustment(wheelsA),
      saturation: 0.35,
      temperature: 0.42,
      tint: 0.12,
    };
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: clipAInitial.id,
      adjustment: adjA,
    });
    clipLutActions.setClipLutGrading(clipAInitial.id, {
      selectedLutId: "warm-golden",
      intensity: 0.82,
      bypassed: false,
    });

    // クリップ B: 独自の寒色ホワイトバランス + 既存彩度 + Gray-World 自動 WB を保持
    const originalClipBAdj = {
      exposure: -0.1,
      contrast: 0.04,
      highlights: 0.02,
      shadows: 0.05,
      saturation: -0.22,
      temperature: -0.48,
      tint: -0.19,
    };
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: clipBInitial.id,
      adjustment: originalClipBAdj,
    });
    const coolPlate = buildColorMatchTestPlate(16, 12, "warm-cast");
    const clipBWbBefore = clipColorMatchActions.runClipAutoWhiteBalance(
      clipBInitial.id,
      coolPlate.data,
      "gray-world",
    );
    clipLutActions.setClipLutGrading(clipBInitial.id, {
      selectedLutId: "fuji-eterna",
      intensity: 0.3,
      bypassed: false,
    });

    const clipA = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    const clipB = timeline.tracks.find((t) => t.id === "v1")?.clips[1];
    expect(clipA).toBeDefined();
    expect(clipB).toBeDefined();
    if (!clipA || !clipB) return;

    // クリップ A の色調をコピーし、ホイール + LUT のみ選択してクリップ B へ貼り付け
    const clipboard = createColorGradeClipboard(
      clipA.id,
      clipA.name,
      clipA.adjustment,
      wheelsA,
      resolveClipLutGrading(getClipLutStoreState(), clipA.id),
      resolveClipColorMatchWipe(getClipColorMatchStoreState(), clipA.id),
    );
    const recipeFromA = extractGradeRecipeFromClipboard(clipboard);
    const directRecipeFromA = extractGradeRecipeFromClip(clipA, {
      wheels: wheelsA,
      lutGrading: resolveClipLutGrading(getClipLutStoreState(), clipA.id),
    });
    expect(recipeFromA.lut).toEqual(directRecipeFromA.lut);

    const selectiveMask: GradePasteMask = {
      wheels: true,
      tone: false,
      whiteBalance: false,
      lut: true,
    };
    const appliedToB = applyGradeRecipeToClip(clipB, recipeFromA, selectiveMask, {
      lutByClip: getClipLutStoreState().lutByClip,
      colorMatchByClip: getClipColorMatchStoreState().colorMatchByClip,
    });

    expect(appliedToB.changed).toBe(true);
    // WB とトーン彩度は一切上書きされず、クリップ B の値を維持
    expect(appliedToB.adjustment.temperature).toBe(-0.48);
    expect(appliedToB.adjustment.tint).toBe(-0.19);
    expect(appliedToB.adjustment.saturation).toBe(-0.22);
    expect(appliedToB.colorMatchPatch).toBeUndefined();

    // ホイール（暗部・明部・ホイール輝度）と 3D LUT はクリップ A の値が適用される
    expect(appliedToB.adjustment.shadows).toBe(-0.2);
    expect(appliedToB.adjustment.highlights).toBe(0.28);
    expect(appliedToB.wheels.lift.x).toBeCloseTo(-0.25, 2);
    expect(appliedToB.wheels.gain.x).toBeCloseTo(0.45, 2);
    expect(appliedToB.lutPatch).toEqual({
      selectedLutId: "warm-golden",
      intensity: 0.82,
      bypassed: false,
    });

    // 実バックエンドクライアントとストアへ永続化し、読み戻して検証
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: clipB.id,
      adjustment: appliedToB.adjustment,
    });
    if (appliedToB.lutPatch) {
      clipLutActions.setClipLutGrading(clipB.id, appliedToB.lutPatch);
    }

    const persistedTimeline = await client.getTimeline(project.id);
    const persistedClipB = persistedTimeline.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === clipB.id);
    expect(persistedClipB?.adjustment.shadows).toBe(-0.2);
    expect(persistedClipB?.adjustment.highlights).toBe(0.28);
    expect(persistedClipB?.adjustment.temperature).toBe(-0.48);
    expect(persistedClipB?.adjustment.tint).toBe(-0.19);
    expect(persistedClipB?.adjustment.saturation).toBe(-0.22);

    const persistedClipBLut = resolveClipLutGrading(getClipLutStoreState(), clipB.id);
    expect(persistedClipBLut.selectedLutId).toBe("warm-golden");
    expect(persistedClipBLut.intensity).toBe(0.82);

    const persistedClipBWb = resolveClipColorMatchWipe(getClipColorMatchStoreState(), clipB.id);
    expect(persistedClipBWb.whiteBalanceMode).toBe("gray-world");
    expect(persistedClipBWb.whiteBalance).toEqual(clipBWbBefore.whiteBalance);
  });

  it("シナリオ 3: ビデオトラック 1 の全 3 クリップへ組み込み PowerGrade「シネマ・ティール＆オレンジ」を一括適用し、トラック 2 のクリップは未変更のまま維持する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "PowerGrades_Batch_Track_Apply",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: [
        "/media/v1_cut1.mp4",
        "/media/v1_cut2.mp4",
        "/media/v1_cut3.mp4",
        "/media/v2_broll.mp4",
      ],
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: added.addedAssets.slice(0, 3).map((asset, idx) => ({
        assetId: asset.id,
        name: `V1_Cut${idx + 1}`,
        durationMs: 3000,
      })),
    });
    // Video Track 2 を追加して別クリップを配置
    timeline = await client.addTimelineTrack({
      projectId: project.id,
      id: "v2",
      name: "V2 B-Roll",
      kind: "video",
    });
    const v2Track = timeline.tracks.find((t) => t.kind === "video" && t.id !== "v1");
    expect(v2Track).toBeDefined();
    if (!v2Track) return;

    timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: v2Track.id,
      items: [
        {
          assetId: added.addedAssets[3].id,
          name: "V2_BRoll",
          durationMs: 4000,
        },
      ],
    });
    const v2ClipBefore = timeline.tracks.find((t) => t.id === v2Track.id)?.clips[0];
    expect(v2ClipBefore).toBeDefined();
    if (!v2ClipBefore) return;

    const v2DistinctAdj = {
      exposure: 0.4,
      contrast: -0.1,
      highlights: 0.05,
      shadows: 0.12,
      saturation: -0.3,
      temperature: -0.25,
      tint: 0.08,
    };
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: v2Track.id,
      clipId: v2ClipBefore.id,
      adjustment: v2DistinctAdj,
    });
    clipLutActions.setClipLutGrading(v2ClipBefore.id, {
      selectedLutId: "monochrome-noir",
      intensity: 0.5,
      bypassed: false,
    });

    // 組み込み PowerGrade「シネマ・ティール＆オレンジ」を V1 の全 3 クリップへ一括適用
    const cinemaTealOrange = BUILTIN_POWER_GRADES.find(
      (still) => still.name === "シネマ・ティール＆オレンジ",
    );
    expect(cinemaTealOrange).toBeDefined();
    if (!cinemaTealOrange) return;

    const batch = applyGradeRecipeToTimelineTrack(
      timeline,
      "v1",
      cinemaTealOrange.recipe,
      DEFAULT_GRADE_PASTE_MASK,
      {
        proEdits: {
          lutByClip: getClipLutStoreState().lutByClip,
          colorMatchByClip: getClipColorMatchStoreState().colorMatchByClip,
        },
      },
    );

    expect(batch.trackId).toBe("v1");
    expect(batch.updatedCount).toBe(3);
    expect(batch.patches).toHaveLength(3);

    for (const patch of batch.patches) {
      timeline = await client.updateClipAdjustment({
        projectId: project.id,
        trackId: patch.trackId,
        clipId: patch.clipId,
        adjustment: patch.adjustment,
      });
      if (patch.lutPatch) {
        clipLutActions.setClipLutGrading(patch.clipId, patch.lutPatch);
      }
    }

    // V1 全 3 クリップがシネマ・ティール＆オレンジの色調 + teal-orange LUT へ統一される
    const updatedV1Clips = timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(updatedV1Clips).toHaveLength(3);
    for (const clip of updatedV1Clips) {
      expect(clip.adjustment.exposure).toBe(cinemaTealOrange.recipe.color.exposure);
      expect(clip.adjustment.contrast).toBe(cinemaTealOrange.recipe.color.contrast);
      expect(clip.adjustment.shadows).toBe(cinemaTealOrange.recipe.color.shadows);
      expect(clip.adjustment.highlights).toBe(cinemaTealOrange.recipe.color.highlights);
      expect(clip.adjustment.saturation).toBe(cinemaTealOrange.recipe.color.saturation);
      expect(clip.adjustment.temperature).toBe(cinemaTealOrange.recipe.color.temperature);
      expect(clip.adjustment.tint).toBe(cinemaTealOrange.recipe.color.tint);

      const lutState = resolveClipLutGrading(getClipLutStoreState(), clip.id);
      expect(lutState.selectedLutId).toBe("teal-orange");
      expect(lutState.intensity).toBe(0.72);
    }

    // V2 のクリップは色調・LUT ともに 100% 未変更のまま保持される
    const updatedV2Clip = timeline.tracks.find((t) => t.id === v2Track.id)?.clips[0];
    expect(updatedV2Clip?.adjustment).toEqual(v2DistinctAdj);
    expect(resolveClipLutGrading(getClipLutStoreState(), v2ClipBefore.id)).toEqual({
      selectedLutId: "monochrome-noir",
      intensity: 0.5,
      bypassed: false,
    });

    // デスクトップ (1920x1080) & ノート PC (1280x720) 密度で PowerGrades ギャラリー UI が綺麗に描画される
    for (const density of ["desktop", "laptop"] as const) {
      const studio = buildMockStudioController(added.project, timeline, {
        density,
        selectedTrackId: "v1",
        selectedClipId: updatedV1Clips[0].id,
      });
      const panelHtml = renderToStaticMarkup(
        createElement(ColorWheelsPanel, {
          studio,
          selectedClip: updatedV1Clips[0],
          initialPowerGradesOpen: true,
        }),
      );
      expect(panelHtml).toContain('data-testid="powergrades-gallery-panel"');
      expect(panelHtml).toContain("スチル保存");
      expect(panelHtml).toContain("コピー");
      expect(panelHtml).toContain("貼り付け");
      expect(panelHtml).toContain("トラック全体へ適用");
      expect(panelHtml).toContain("3件");
      expect(panelHtml).toContain("ホイール");
      expect(panelHtml).toContain("トーン");
      expect(panelHtml).toContain("WB");
      expect(panelHtml).toContain("LUT");
      expect(panelHtml).toContain("書き出し");
      expect(panelHtml).toContain("読み込み");
      for (const builtIn of BUILTIN_POWER_GRADES) {
        expect(panelHtml).toContain(builtIn.name);
        expect(panelHtml).not.toContain(`data-testid="powergrade-delete-${builtIn.id}"`);
      }
    }
  });
});
