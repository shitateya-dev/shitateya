import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  DeliveryQcPanel,
  executeQcAutoFixBatch,
  executeQcRollbackBatch,
} from "../features/topbar/DeliveryQcPanel";
import {
  BUILTIN_DELIVERY_QC_PROFILES,
  DELIVERY_QC_CSV_BOM,
  DELIVERY_QC_MAX_CUSTOM_PROFILES,
  DELIVERY_QC_MAX_JSON_BYTES,
  DELIVERY_QC_PROFILE_PACK_SCHEMA,
  DELIVERY_QC_PROFILE_PACK_VERSION,
  DELIVERY_QC_REPORT_SCHEMA,
  type DeliveryQcProfile,
  escapeQcCsvCell,
  evaluateDeliveryQc,
  exportDeliveryQcProfilePackJson,
  exportDeliveryQcReportCsv,
  exportDeliveryQcReportJson,
  exportDeliveryQcReportMarkdown,
  getBuiltInQcPreset,
  importDeliveryQcProfilePackJson,
  orderBatchAutoFixPlans,
  prevalidateJsonSafety,
  utf8ByteLength,
} from "../features/topbar/deliveryQcEngine";
import {
  createCustomQcProfile,
  createQcHistory,
  DELIVERY_QC_HISTORY_LIMIT,
  deleteCustomQcProfile,
  duplicateQcProfile,
  filterAndSortQcProfiles,
  loadDeliveryQcState,
  pushQcHistory,
  redoQcHistory,
  resolveQcStorageKey,
  saveDeliveryQcState,
  toggleCustomQcProfileFavorite,
  undoQcHistory,
  updateCustomQcProfile,
} from "../features/topbar/deliveryQcStore";
import { ExportModal } from "../features/topbar/ExportModal";
import type {
  MediaAssetDto_Serialize,
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function createMemoryStorage(): {
  storage: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (k) => (map.has(k) ? (map.get(k) ?? null) : null),
      setItem: (k, v) => {
        map.set(k, String(v));
      },
      removeItem: (k) => {
        map.delete(k);
      },
    },
  };
}

function makeClip(
  id: string,
  overrides: Partial<TimelineClipDto_Serialize> = {},
): TimelineClipDto_Serialize {
  return {
    id,
    name: `クリップ ${id}`,
    sourcePath: `media/${id}.mp4`,
    startMs: 0,
    durationMs: 10_000,
    sourceInMs: 0,
    sourceFpsNum: 30,
    sourceFpsDen: 1,
    transform: {
      cropX: null,
      cropY: null,
      cropWidth: null,
      cropHeight: null,
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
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
    audioGainDb: 0,
    fadeInMs: 20,
    fadeOutMs: 20,
    muted: false,
    ...overrides,
  };
}

function makeCue(
  id: string,
  startMs: number,
  endMs: number,
  text: string,
  styleOverrides: Partial<SubtitleCueDto_Serialize["style"]> = {},
): SubtitleCueDto_Serialize {
  return {
    id,
    startMs,
    endMs,
    text,
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      fontSize: 36,
      position: "bottom",
      offsetX: 0,
      offsetY: -0.1,
      ...styleOverrides,
    },
  };
}

function makeHealthyTimeline(projectId = "proj_clean_1235"): TimelineSnapshotDto_Serialize {
  return {
    projectId,
    width: 1920,
    height: 1080,
    fps: 30,
    fpsNum: 30,
    fpsDen: 1,
    totalDurationMs: 20_000,
    activeMixPreset: "full_mix",
    audibleTrackIds: ["v1", "a_bgm"],
    tracks: [
      {
        id: "v1",
        name: "V1 メイン映像",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        gainDb: 0,
        clips: [
          makeClip("c1", { startMs: 0, durationMs: 10_000 }),
          makeClip("c2", { startMs: 10_000, durationMs: 10_000 }),
        ],
        subtitleCues: [],
      },
      {
        id: "a_bgm",
        name: "A1 BGM",
        kind: "audio_bgm",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: -6,
        gainDb: -6,
        clips: [makeClip("bgm1", { startMs: 0, durationMs: 20_000, sourcePath: "media/bgm.wav" })],
        subtitleCues: [],
      },
      {
        id: "s1",
        name: "S1 字幕",
        kind: "subtitle",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        gainDb: 0,
        clips: [],
        subtitleCues: [
          makeCue("cue1", 500, 3500, "こんにちは、テストです。"),
          makeCue("cue2", 4000, 7000, "納品前の確認を行います。"),
        ],
      },
    ],
    duckingRules: [],
    revision: 1,
  };
}

function makeAsset(
  id: string,
  pathStr: string,
  overrides: Partial<MediaAssetDto_Serialize> = {},
): MediaAssetDto_Serialize {
  return {
    id,
    name: pathStr.split("/").pop() ?? id,
    path: pathStr,
    kind: "video",
    width: 1920,
    height: 1080,
    durationMs: 30_000,
    fps: 30,
    waveformPeaks: [],
    fileSizeBytes: 1024 * 1024,
    thumbnailUri: "",
    ...overrides,
  };
}

function buildMockStudio(
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const project = {
    id: timeline.projectId,
    name: "納品前QC検証プロジェクト",
    revision: 1,
    canvas: {
      width: timeline.width,
      height: timeline.height,
      fps: timeline.fps,
      backgroundHex: "#141518",
    },
    layers: [],
    crop: null,
  } as unknown as ProjectSnapshotDto_Serialize;

  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.47",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
    density: "desktop",
    viewportWidth: 1280,
    statusMessage: "",
    lastError: null,
    isDirty: false,
    projectFilePath: null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project.id,
      lastRevision: 1,
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: true,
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
    selectedLayerId: null,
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
    loopPlayback: false,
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
    setClipMuted: asyncNoop,
    setClipAudioMix: asyncNoop,
    ...overrides,
  } as StudioStateController;
}

describe("Issue #1235: 納品前プリフライト自動検査＆安全自動修正スタジオ 利用者シナリオ", () => {
  it("シナリオ 1: 健全タイムラインで誤検出 0・空タイムラインで偽グリーン防止・5種基準と全検査項目が正確に検出される", () => {
    expect(BUILTIN_DELIVERY_QC_PROFILES).toHaveLength(5);

    // 健全なタイムライン -> 合格 100%・誤検出 0 件
    const cleanReport = evaluateDeliveryQc(
      makeHealthyTimeline(),
      getBuiltInQcPreset("youtube_standard"),
    );
    expect(cleanReport.overallStatus).toBe("pass");
    expect(cleanReport.blockerCount).toBe(0);
    expect(cleanReport.warningCount).toBe(0);
    expect(cleanReport.passRatePct).toBe(100);
    expect(cleanReport.issues).toHaveLength(0);

    // 空タイムライン -> 不合格・0%（偽グリーン防止）
    const emptyTimeline: TimelineSnapshotDto_Serialize = {
      ...makeHealthyTimeline(),
      totalDurationMs: 0,
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [],
        },
      ],
    };
    const emptyReport = evaluateDeliveryQc(emptyTimeline, getBuiltInQcPreset("youtube_standard"));
    expect(emptyReport.overallStatus).toBe("fail");
    expect(emptyReport.passRatePct).toBe(0);
    expect(emptyReport.passedCount).toBe(0);
    expect(emptyReport.isEmptyTimeline).toBe(true);

    // 静止画のみのスライドショー -> 無音警告検出・静止画に対する不要フェード誤検出なし
    const stillSlideshow: TimelineSnapshotDto_Serialize = {
      ...makeHealthyTimeline(),
      audibleTrackIds: ["v1"],
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 0,
          clips: [
            makeClip("img1", {
              startMs: 0,
              durationMs: 5000,
              sourcePath: "media/slide1.png",
              fadeInMs: 0,
              fadeOutMs: 0,
              muted: false,
            }),
          ],
          subtitleCues: [],
        },
      ],
    };
    const stillReport = evaluateDeliveryQc(stillSlideshow, getBuiltInQcPreset("youtube_standard"));
    expect(stillReport.issues.some((i) => i.code === "audio_track_silent")).toBe(true);
    expect(stillReport.issues.some((i) => i.code === "audio_missing_fade")).toBe(false);

    // 有理数 FPS 比較 (targetFps 未指定で fpsNum/fpsDen を維持)
    const ntscTimeline: TimelineSnapshotDto_Serialize = {
      ...makeHealthyTimeline(),
      fps: 30,
      fpsNum: 30000,
      fpsDen: 1001,
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 0,
          clips: [
            makeClip("ntsc_ok", {
              startMs: 0,
              durationMs: 10_000,
              sourceFpsNum: 30000,
              sourceFpsDen: 1001,
            }),
            makeClip("ntsc_bad", {
              startMs: 10_000,
              durationMs: 10_000,
              sourceFpsNum: 30,
              sourceFpsDen: 1,
            }),
          ],
          subtitleCues: [],
        },
      ],
    };
    const ntscReport = evaluateDeliveryQc(ntscTimeline, getBuiltInQcPreset("youtube_standard"));
    expect(
      ntscReport.issues.some((i) => i.code === "video_fps_mismatch" && i.clipId === "ntsc_ok"),
    ).toBe(false);
    expect(
      ntscReport.issues.some((i) => i.code === "video_fps_mismatch" && i.clipId === "ntsc_bad"),
    ).toBe(true);

    // 複合違反タイムラインで全ルールが検出される
    const assets: MediaAssetDto_Serialize[] = [
      makeAsset("a1", "media/c1.mp4", { durationMs: 5_000, fps: 30 }),
      makeAsset("a2", "media/zero.mp4", { fileSizeBytes: 0, fps: 24000 / 1001 }),
    ];
    const brokenTimeline: TimelineSnapshotDto_Serialize = {
      projectId: "proj_broken_1235",
      width: 1920,
      height: 1080,
      fps: 24,
      fpsNum: 24,
      fpsDen: 1,
      totalDurationMs: 45_000, // Web広告 30秒上限超過
      activeMixPreset: "full_mix",
      audibleTrackIds: ["v1", "a_vo"],
      tracks: [
        {
          id: "v1",
          name: "V1 映像",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 0,
          clips: [
            makeClip("c1", {
              startMs: 33, // 冒頭黒隙間
              durationMs: 4967,
              sourceInMs: 100, // 100 + 5000 > asset.durationMs (5000) -> 延長不可
              sourcePath: "media/c1.mp4",
              transform: {
                cropX: null,
                cropY: null,
                cropWidth: null,
                cropHeight: null,
                zoom: 1.8, // 過度拡大 180%
                panX: 0,
                panY: 0,
                rotationDeg: 0,
                opacity: 1,
              },
              sourceFpsNum: 24000,
              sourceFpsDen: 1001, // 23.976 vs 24.000 (有理数 FPS 差検出)
              audioGainDb: 6, // クリッピング恐れ
              fadeInMs: 0,
              fadeOutMs: 0,
              muted: false, // ナレーション重複
            }),
            makeClip("c2", {
              startMs: 5033, // 33ms 極短黒隙間 (prevAsset 尺超過で延長不可スキップ検証も兼ねる)
              durationMs: 6000,
              sourcePath: "media/zero.mp4", // 0バイト破損
              sourceFpsNum: 24,
              sourceFpsDen: 1,
              muted: true,
            }),
            makeClip("c3", {
              startMs: 10_500, // 533ms クリップ重なり
              durationMs: 5000,
              sourcePath: "media/still.png", // 静止画 -> FPS チェック対象外
              sourceFpsNum: 60,
              sourceFpsDen: 1,
              muted: true,
            }),
            makeClip("c_comp", {
              startMs: 15_500,
              durationMs: 5000,
              sourcePath: "",
              compoundClipId: "comp_1", // 複合クリップはリンク切れ対象外
              muted: true,
            }),
          ],
          subtitleCues: [],
        },
        {
          id: "a_vo",
          name: "A2 ナレーション",
          kind: "audio_ambient",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 2, // トラックゲイン加算
          clips: [
            makeClip("vo1", {
              startMs: 0,
              durationMs: 4000,
              sourcePath: "media/vo.wav",
              audioGainDb: -1, // 合算 +1dB > 0dB -> クリッピング恐れ
            }),
          ],
          subtitleCues: [],
        },
        {
          id: "s1",
          name: "S1 字幕",
          kind: "subtitle",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [
            makeCue("sub1", 0, 600, "一瞬で読むには長すぎる字幕文章です\n二行目\n三行目", {
              offsetY: 0.02,
            }),
            makeCue(
              "sub2",
              400,
              9000,
              "これは非常に長い表示時間の字幕で一文字ずつ確認が必要です。",
              {
                offsetY: 0.02,
              },
            ),
          ],
        },
      ],
      duckingRules: [],
      revision: 1,
    };

    const webAdReport = evaluateDeliveryQc(brokenTimeline, getBuiltInQcPreset("web_ad_cm"), {
      mediaAssets: assets,
    });
    const codes = new Set(webAdReport.issues.map((i) => i.code));
    expect(codes).toContain("video_duration_out_of_range");
    expect(codes).toContain("video_black_gap");
    expect(codes).toContain("video_clip_overlap");
    expect(codes).toContain("video_low_res_upscale");
    expect(codes).toContain("video_missing_media");
    expect(codes).toContain("video_fps_mismatch");
    expect(codes).toContain("subtitle_cps_exceeded");
    expect(codes).toContain("subtitle_lines_exceeded");
    expect(codes).toContain("subtitle_line_length_exceeded");
    expect(codes).toContain("subtitle_duration_bounds");
    expect(codes).toContain("subtitle_overlap");
    expect(codes).toContain("audio_narration_overlap");
    expect(codes).toContain("audio_clipping_risk");
    expect(codes).toContain("audio_missing_fade");
    expect(webAdReport.overallStatus).toBe("fail");

    // 複合クリップ・静止画 FPS が誤検出されていない
    expect(webAdReport.issues.some((i) => i.clipId === "c_comp")).toBe(false);
    expect(
      webAdReport.issues.some((i) => i.code === "video_fps_mismatch" && i.clipId === "c3"),
    ).toBe(false);

    // prevAsset (5000ms) 上限超過の黒隙間は自動延長不可（手動確認）になる
    const c1Gap = webAdReport.issues.find(
      (i) => i.code === "video_black_gap" && i.clipId === "c1" && i.timeMs === 5000,
    );
    expect(c1Gap?.autoFix).toBeNull();
    expect(c1Gap?.manualReason).toContain("素材尺上限");

    // 9:16 縦型プリセットでは横型キャンバスに対する比率不一致と UI 安全域逸脱を fail 検出
    const shortsReport = evaluateDeliveryQc(brokenTimeline, getBuiltInQcPreset("shorts_vertical"));
    expect(shortsReport.issues.some((i) => i.code === "video_aspect_mismatch")).toBe(true);
    const safeIssue = shortsReport.issues.find((i) => i.code === "subtitle_safe_zone");
    expect(safeIssue?.severity).toBe("fail");

    // 全トラックミュート -> audio_track_silent 検出
    const silentTimeline: TimelineSnapshotDto_Serialize = {
      ...makeHealthyTimeline(),
      tracks: makeHealthyTimeline().tracks.map((t) =>
        t.kind === "subtitle" ? t : { ...t, muted: true },
      ),
    };
    const silentReport = evaluateDeliveryQc(silentTimeline, getBuiltInQcPreset("broadcast_arib"));
    expect(silentReport.issues.some((i) => i.code === "audio_track_silent")).toBe(true);
    expect(silentReport.issues.find((i) => i.code === "audio_track_silent")?.severity).toBe("fail");

    // activeMixPreset: music_only 時は audio_ambient のみのタイムラインは無音になる
    const musicOnlySilent: TimelineSnapshotDto_Serialize = {
      ...makeHealthyTimeline(),
      activeMixPreset: "music_only",
      tracks: makeHealthyTimeline().tracks.map((t) =>
        t.kind === "audio_bgm" ? { ...t, muted: true } : t,
      ),
    };
    expect(
      evaluateDeliveryQc(musicOnlySilent, getBuiltInQcPreset("youtube_standard")).issues.some(
        (i) => i.code === "audio_clipping_risk",
      ),
    ).toBe(false);
  });

  it("シナリオ 2: 自動修正順序・再検査での解消・完全取り消し・非先頭字幕トラック保護・ExportModal qc タブ契約", async () => {
    const timeline: TimelineSnapshotDto_Serialize = {
      projectId: "proj_fix_1235",
      width: 1920,
      height: 1080,
      fps: 30,
      fpsNum: 30,
      fpsDen: 1,
      totalDurationMs: 12_000,
      activeMixPreset: "full_mix",
      audibleTrackIds: ["v1", "a_vo"],
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 0,
          clips: [
            makeClip("c1", {
              startMs: 0,
              durationMs: 4000,
              audioGainDb: 5,
              fadeInMs: 0,
              fadeOutMs: 0,
              muted: false,
            }),
            makeClip("c2", {
              startMs: 4033, // 33ms 黒隙間
              durationMs: 4000,
              muted: true,
            }),
          ],
          subtitleCues: [],
        },
        {
          id: "a_vo",
          name: "A2 ナレーション",
          kind: "audio_ambient",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 0,
          clips: [
            makeClip("vo1", {
              startMs: 500,
              durationMs: 3000,
              sourcePath: "media/vo.wav",
            }),
          ],
          subtitleCues: [],
        },
        {
          id: "s1",
          name: "S1 主字幕",
          kind: "subtitle",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [
            makeCue("sub1", 500, 3500, "主字幕１"),
            makeCue("sub2", 3000, 5500, "主字幕２"),
          ],
        },
        {
          id: "s2",
          name: "S2 補助字幕",
          kind: "subtitle",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [
            makeCue("sub2a", 500, 3500, "副字幕１"),
            makeCue("sub2b", 3000, 5500, "副字幕２"),
          ],
        },
      ],
      duckingRules: [],
      revision: 1,
    };

    const preset = getBuiltInQcPreset("broadcast_arib");
    const initial = evaluateDeliveryQc(timeline, preset);
    const ordered = orderBatchAutoFixPlans(initial.issues);

    // 先頭字幕トラック(s1)は自動修正可、2本目字幕トラック(s2)は手動確認スキップ
    expect(ordered.some((p) => p.cueId === "sub1" && p.kind === "trim_subtitle_overlap")).toBe(
      true,
    );
    expect(ordered.some((p) => p.cueId === "sub2a")).toBe(false);
    expect(
      initial.issues.find((i) => i.cueId === "sub2a" && i.code === "subtitle_overlap")
        ?.manualReason,
    ).toContain("先頭字幕トラック以外");

    // 決定論的順序: 隙間延長 -> 消音 -> ゲインクランプ -> フェード -> 字幕重複
    const kinds = ordered.map((p) => p.kind);
    expect(kinds.indexOf("extend_prev_clip_gap")).toBeLessThan(kinds.indexOf("mute_video_clip"));
    expect(kinds.indexOf("mute_video_clip")).toBeLessThan(kinds.indexOf("clamp_clip_gain"));
    expect(kinds.indexOf("clamp_clip_gain")).toBeLessThan(kinds.indexOf("trim_subtitle_overlap"));

    // 公開アクション経由の適用をシミュレートし再検査で解消を確認
    const audioMixCalls: unknown[][] = [];
    const mutated: TimelineSnapshotDto_Serialize = structuredClone(timeline);
    const setClipAudioMix = vi.fn(async (...args: unknown[]) => {
      audioMixCalls.push(args);
      const [clipId, gain, fadeIn, fadeOut] = args as [string, number, number, number];
      for (const tr of mutated.tracks) {
        const c = tr.clips.find((x) => x.id === clipId);
        if (c) {
          c.audioGainDb = gain;
          c.fadeInMs = fadeIn;
          c.fadeOutMs = fadeOut;
        }
      }
    });

    for (const plan of ordered) {
      if (plan.kind === "extend_prev_clip_gap" && plan.clipId && plan.targetDurationMs) {
        const c = mutated.tracks
          .find((t) => t.id === plan.trackId)
          ?.clips.find((x) => x.id === plan.clipId);
        if (c) c.durationMs = plan.targetDurationMs;
      } else if (plan.kind === "mute_video_clip" && plan.clipId) {
        const c = mutated.tracks
          .find((t) => t.id === plan.trackId)
          ?.clips.find((x) => x.id === plan.clipId);
        if (c) c.muted = true;
      } else if (
        plan.kind === "clamp_clip_gain" &&
        plan.clipId &&
        plan.targetGainDb !== undefined
      ) {
        await setClipAudioMix(
          plan.clipId,
          plan.targetGainDb,
          plan.targetFadeInMs ?? 0,
          plan.targetFadeOutMs ?? 0,
        );
      } else if (plan.kind === "trim_subtitle_overlap" && plan.targetEndMs !== undefined) {
        const s1 = mutated.tracks.find((t) => t.id === "s1");
        if (s1) {
          const idx = s1.subtitleCues.findIndex((c) => c.id === plan.cueId);
          if (idx >= 0) {
            s1.subtitleCues[idx] = { ...s1.subtitleCues[idx], endMs: plan.targetEndMs };
          }
        }
      }
    }

    // setClipAudioMix に空の dspPatch を渡さず 4 引数で既存 DSP を保護
    expect(audioMixCalls.every((c) => c.length === 4)).toBe(true);

    const afterFix = evaluateDeliveryQc(mutated, preset);
    expect(afterFix.issues.some((i) => i.code === "video_black_gap")).toBe(false);
    expect(afterFix.issues.some((i) => i.code === "audio_narration_overlap")).toBe(false);
    expect(afterFix.issues.some((i) => i.code === "audio_clipping_risk")).toBe(false);
    expect(afterFix.issues.some((i) => i.cueId === "sub1" && i.code === "subtitle_overlap")).toBe(
      false,
    );

    // ExportModal の qc タブ配線契約（ファイル名欄・MP4 書き出しボタン非露出・専用概要・単一主 CTA）
    const modalHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: buildMockStudio(timeline),
        initialTarget: "qc",
      }),
    );
    expect(modalHtml).toContain('data-testid="export-tab-qc"');
    expect(modalHtml).toContain('data-testid="delivery-qc-panel"');
    expect(modalHtml).toContain('data-testid="export-qc-summary-badge"');
    expect(modalHtml).toContain('data-testid="export-qc-footer-rerun-btn"');
    expect(modalHtml).toContain('data-testid="export-qc-footer-video-btn"');
    expect(modalHtml).not.toContain("出力ファイル名");
    expect(modalHtml).not.toContain("MP4 を書き出す");
    expect(modalHtml).not.toContain('data-testid="export-add-to-queue-btn"');

    // 単体レンダリングで単一 role="alert"（初期は 0 件、エラーなし）
    const panelHtml = renderToStaticMarkup(
      createElement(DeliveryQcPanel, {
        studio: buildMockStudio(timeline),
        targetWidth: 1920,
        targetHeight: 1080,
        targetFps: 30,
      }),
    );
    expect(panelHtml).toContain('data-testid="delivery-qc-batch-fix-btn"');
    expect(panelHtml).not.toContain('role="alert"');

    // target === "qc" 時は ExportModal 既存 export-error-diagnostic が抑止され二重 role="alert" にならない
    const qcWithDiagHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: buildMockStudio(timeline),
        initialTarget: "qc",
        exportDiagnostic: {
          category: "permission_or_io",
          operation: "export",
          title: "以前の書き出しエラー",
          reason: "テスト",
          remediation: "再試行",
          rawMessage: "test error",
          canRetry: true,
        },
      }),
    );
    expect(qcWithDiagHtml).not.toContain('data-testid="export-error-diagnostic"');
    expect(qcWithDiagHtml).not.toContain('role="alert"');

    // 同一クリップ(gain+fade) & 同一字幕(overlap+safe_zone) 併発の一括修正が相互上書きせず両方解消し、取り消しで完全復元する
    const comboTimeline: TimelineSnapshotDto_Serialize = {
      projectId: "proj_combo_1235",
      width: 1080,
      height: 1920,
      fps: 30,
      fpsNum: 30,
      fpsDen: 1,
      totalDurationMs: 12_000,
      activeMixPreset: "full_mix",
      audibleTrackIds: ["v1"],
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 0,
          clips: [
            makeClip("v_combo", {
              startMs: 0,
              durationMs: 1500, // short -> audio_missing_fade
              audioGainDb: 6, // audio_clipping_risk
              fadeInMs: 0,
              fadeOutMs: 0,
              muted: false,
            }),
          ],
          subtitleCues: [],
        },
        {
          id: "s1",
          name: "S1",
          kind: "subtitle",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [],
          subtitleCues: [
            makeCue("sub_combo", 0, 3500, "テスト字幕", { offsetY: 0.04 }), // overlap + safe_zone
            makeCue("sub_next", 3000, 5000, "次", { offsetY: -0.25 }),
          ],
        },
      ],
      duckingRules: [],
      revision: 1,
    };
    const comboPreset = getBuiltInQcPreset("shorts_vertical");
    const comboInitial = evaluateDeliveryQc(comboTimeline, comboPreset);
    const comboPlans = orderBatchAutoFixPlans(comboInitial.issues);
    expect(comboPlans.some((p) => p.kind === "clamp_clip_gain")).toBe(true);
    expect(comboPlans.some((p) => p.kind === "add_micro_fade")).toBe(true);
    expect(comboPlans.some((p) => p.kind === "trim_subtitle_overlap")).toBe(true);
    expect(comboPlans.some((p) => p.kind === "shift_subtitle_safe_zone")).toBe(true);

    const liveTimeline: TimelineSnapshotDto_Serialize = structuredClone(comboTimeline);
    let liveError: string | null = null;
    const liveStudio = {
      trimTimelineClip: async (
        trackId: string,
        clipId: string,
        patch: { durationMs?: number | null },
      ) => {
        const c = liveTimeline.tracks
          .find((t) => t.id === trackId)
          ?.clips.find((x) => x.id === clipId);
        if (c && patch.durationMs != null) c.durationMs = patch.durationMs;
      },
      moveTimelineClip: async (
        fromTrackId: string,
        clipId: string,
        _toTrackId: string,
        targetStartMs: number,
      ) => {
        const c = liveTimeline.tracks
          .find((t) => t.id === fromTrackId)
          ?.clips.find((x) => x.id === clipId);
        if (c) c.startMs = targetStartMs;
      },
      setClipMuted: async (trackId: string, clipId: string, muted: boolean) => {
        const c = liveTimeline.tracks
          .find((t) => t.id === trackId)
          ?.clips.find((x) => x.id === clipId);
        if (c) c.muted = muted;
      },
      setClipAudioMix: async (
        clipId: string,
        gainDb: number,
        fadeInMs: number,
        fadeOutMs: number,
      ) => {
        for (const tr of liveTimeline.tracks) {
          const c = tr.clips.find((x) => x.id === clipId);
          if (c) {
            c.audioGainDb = gainDb;
            c.fadeInMs = fadeInMs;
            c.fadeOutMs = fadeOutMs;
          }
        }
      },
      upsertSubtitleCue: async (cue: SubtitleCueDto_Serialize) => {
        const s1 = liveTimeline.tracks.find((t) => t.kind === "subtitle");
        if (!s1) return;
        const idx = s1.subtitleCues.findIndex((c) => c.id === cue.id);
        if (idx >= 0) s1.subtitleCues[idx] = structuredClone(cue);
      },
    };

    const batchRes = await executeQcAutoFixBatch(comboPlans, {
      studio: liveStudio,
      getTimeline: () => liveTimeline,
      getLastError: () => liveError,
      flushState: async () => {},
    });
    expect(batchRes.failed).toBe(0);
    expect(batchRes.fixed).toBe(4);
    const afterBatch = evaluateDeliveryQc(liveTimeline, comboPreset);
    expect(afterBatch.issues.some((i) => i.code === "audio_clipping_risk")).toBe(false);
    expect(afterBatch.issues.some((i) => i.code === "audio_missing_fade")).toBe(false);
    expect(afterBatch.issues.some((i) => i.code === "subtitle_overlap")).toBe(false);
    expect(
      afterBatch.issues.some((i) => i.code === "subtitle_safe_zone" && i.cueId === "sub_combo"),
    ).toBe(false);

    // 取り消しで元の +6dB・フェード0・未トリム3500ms・offsetY 0.04 へ完全復元し違反が復活する
    const rbRes = await executeQcRollbackBatch(batchRes.rollbackItems, {
      studio: liveStudio,
      getTimeline: () => liveTimeline,
      getLastError: () => liveError,
      flushState: async () => {},
    });
    expect(rbRes.failed).toBe(0);
    const afterRollback = evaluateDeliveryQc(liveTimeline, comboPreset);
    expect(afterRollback.issues.some((i) => i.code === "audio_clipping_risk")).toBe(true);
    expect(afterRollback.issues.some((i) => i.code === "audio_missing_fade")).toBe(true);
    expect(afterRollback.issues.some((i) => i.code === "subtitle_overlap")).toBe(true);
    expect(
      afterRollback.issues.some((i) => i.code === "subtitle_safe_zone" && i.cueId === "sub_combo"),
    ).toBe(true);

    // 無言失敗・未提供アクション・no-op は成功計上しない
    liveError = null;
    const silentFailRes = await executeQcAutoFixBatch(
      [
        {
          kind: "mute_video_clip",
          label: "消音",
          trackId: "v1",
          clipId: "v_combo",
        },
        {
          kind: "clamp_clip_gain",
          label: "ゲイン調整",
          trackId: "v1",
          clipId: "v_combo",
          targetGainDb: 0,
        },
      ],
      {
        studio: {
          ...liveStudio,
          setClipMuted: undefined, // 未提供 -> skip
          setClipAudioMix: async () => {
            // no-op (runAction silent return)
          },
        },
        getTimeline: () => liveTimeline,
        getLastError: () => liveError,
        flushState: async () => {},
      },
    );
    expect(silentFailRes.fixed).toBe(0);
    expect(silentFailRes.skipped).toBe(1);
    expect(silentFailRes.failed).toBe(1);
  });

  it("シナリオ 3: 独自基準64件上限・既定保護・projectId分離・Undo/Redo50段・読み戻し検証＆二重障害ロールバック", () => {
    const { storage, map } = createMemoryStorage();
    const baseTh = getBuiltInQcPreset("youtube_standard").thresholds;

    // 空/空白 projectId はストレージキーを生成しない（共通キー漏洩防止）
    expect(resolveQcStorageKey("")).toBeNull();
    expect(resolveQcStorageKey("   ")).toBeNull();
    expect(resolveQcStorageKey("proj_A")).not.toBe(resolveQcStorageKey("proj_B"));

    // 既定基準名・削除・更新保護
    expect(
      createCustomQcProfile([], {
        name: getBuiltInQcPreset("youtube_standard").name,
        thresholds: baseTh,
      }).ok,
    ).toBe(false);
    expect(deleteCustomQcProfile([], "youtube_standard").ok).toBe(false);
    expect(updateCustomQcProfile([], "youtube_standard", { thresholds: baseTh }).ok).toBe(false);

    // 作成・複製・お気に入り・検索・最大64件上限
    let list: readonly DeliveryQcProfile[] = [];
    for (let i = 0; i < DELIVERY_QC_MAX_CUSTOM_PROFILES; i += 1) {
      const res = createCustomQcProfile(list, {
        name: `独自基準 ${i + 1}`,
        description: i === 0 ? "特選CM基準" : "",
        thresholds: baseTh,
      });
      expect(res.ok).toBe(true);
      if (res.ok) list = res.nextProfiles;
    }
    expect(list).toHaveLength(64);
    expect(createCustomQcProfile(list, { name: "65件目", thresholds: baseTh }).ok).toBe(false);
    expect(duplicateQcProfile(list, list[0]).ok).toBe(false);

    const favList = toggleCustomQcProfileFavorite(list, list[1].id);
    const filtered = filterAndSortQcProfiles([], favList, "", true);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe(list[1].id);
    expect(filterAndSortQcProfiles([], favList, "特選CM")).toHaveLength(1);

    // projectId 分離
    expect(
      saveDeliveryQcState(
        "proj_A",
        { version: 1, activeProfileId: list[0].id, customProfiles: [list[0]] },
        storage,
      ).ok,
    ).toBe(true);
    expect(loadDeliveryQcState("proj_A", storage).state.customProfiles).toHaveLength(1);
    expect(loadDeliveryQcState("proj_B", storage).state.customProfiles).toHaveLength(0);

    // 読み戻し不一致ロールバック
    const keyA = resolveQcStorageKey("proj_A") ?? "";
    const prevRaw = map.get(keyA) ?? "";
    const mismatchStorage = {
      getItem: (k: string) =>
        k === keyA ? (mismatchStorageWrites === 1 ? "CORRUPTED" : (map.get(k) ?? null)) : null,
      setItem: (k: string, v: string) => {
        mismatchStorageWrites += 1;
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
    let mismatchStorageWrites = 0;
    const mismatchRes = saveDeliveryQcState(
      "proj_A",
      { version: 1, activeProfileId: "youtube_standard", customProfiles: [] },
      mismatchStorage,
    );
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.rollbackFailed).toBe(false);
    expect(map.get(keyA)).toBe(prevRaw);

    // 二重障害（書込もロールバックも失敗）
    const deadStorage = {
      getItem: () => prevRaw,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const doubleFail = saveDeliveryQcState(
      "proj_A",
      { version: 1, activeProfileId: "youtube_standard", customProfiles: [] },
      deadStorage,
    );
    expect(doubleFail.ok).toBe(false);
    expect(doubleFail.rollbackFailed).toBe(true);
    expect(doubleFail.error).toContain("メモリ状態とは一致していません");

    // 破損 JSON 復旧
    map.set(resolveQcStorageKey("proj_corrupt") ?? "", "{broken");
    const recovered = loadDeliveryQcState("proj_corrupt", storage);
    expect(recovered.recovered).toBe(true);
    expect(recovered.state.customProfiles).toHaveLength(0);

    // 専用 Undo/Redo 上限 50 段
    let hist = createQcHistory({
      activeProfileId: "youtube_standard",
      customProfiles: [],
      draftThresholds: baseTh,
    });
    for (let i = 1; i <= DELIVERY_QC_HISTORY_LIMIT + 10; i += 1) {
      hist = pushQcHistory(hist, {
        activeProfileId: "youtube_standard",
        customProfiles: [],
        draftThresholds: { ...baseTh, maxCps: 10 + (i % 15) },
      });
    }
    expect(hist.past.length).toBe(DELIVERY_QC_HISTORY_LIMIT);
    const undone = undoQcHistory(hist);
    expect(undone).not.toBeNull();
    expect(undone ? redoQcHistory(undone.history) : null).not.toBeNull();
  });

  it("シナリオ 4: レポート 3 形式のサニタイズ/CSV数式防御 と 独自基準 JSON パックの事前厳密防御・原子的拒否", () => {
    const baseTh = getBuiltInQcPreset("youtube_standard").thresholds;
    const report = evaluateDeliveryQc(
      {
        ...makeHealthyTimeline(),
        tracks: [
          {
            id: "v1",
            name: "V1",
            kind: "video",
            muted: false,
            solo: false,
            visible: true,
            volumeDb: 0,
            clips: [
              makeClip("clip_secret1", {
                name: "=SUM(1,2) テスト",
                sourcePath: "/Users/alice/private/raw.mp4",
              }),
            ],
            subtitleCues: [],
          },
        ],
      },
      getBuiltInQcPreset("youtube_standard"),
    );

    const jsonOut = exportDeliveryQcReportJson("案件 /home/bob/proj.sht", report);
    const mdOut = exportDeliveryQcReportMarkdown("案件 \\\\server\\share\\proj.sht", report);
    const csvOut = exportDeliveryQcReportCsv("案件 C:\\Users\\bob\\proj.sht", report);

    expect(jsonOut).toContain(DELIVERY_QC_REPORT_SCHEMA);
    expect(csvOut.startsWith(DELIVERY_QC_CSV_BOM)).toBe(true);
    const leakRe = /\/Users\/|\/home\/|C:\\|\\\\server\\|file:\/\/|clip_secret1|qc_prof_/;
    expect(jsonOut).not.toMatch(leakRe);
    expect(mdOut).not.toMatch(leakRe);
    expect(csvOut).not.toMatch(leakRe);

    // CSV 数式防御（先頭空白・改行後も含む）と純数値保持
    expect(escapeQcCsvCell("=cmd|x")).toBe("'=cmd|x");
    expect(escapeQcCsvCell("  =SUM(A1)")).toBe("'  =SUM(A1)");
    expect(escapeQcCsvCell("\n+1+1")).toBe('"\'\\n+1+1"'.replace("\\n", "\n"));
    expect(escapeQcCsvCell("-1")).toBe("-1");
    expect(escapeQcCsvCell("-14.5")).toBe("-14.5");

    // 正常パック出力と 3 方針取込
    const existing: DeliveryQcProfile[] = [
      {
        id: "qc_prof_1",
        name: "自社基準A",
        shortLabel: "自社A",
        description: "既存",
        isBuiltIn: false,
        favorite: false,
        thresholds: baseTh,
      },
    ];
    const exported = exportDeliveryQcProfilePackJson(existing);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    expect(importDeliveryQcProfilePackJson(existing, exported.json, "skip").skipped).toBe(1);
    expect(importDeliveryQcProfilePackJson(existing, exported.json, "overwrite").overwritten).toBe(
      1,
    );
    const renamed = importDeliveryQcProfilePackJson(existing, exported.json, "rename");
    expect(renamed.renamed).toBe(1);
    expect(renamed.nextProfiles.some((p) => p.name === "自社基準A (2)")).toBe(true);

    // UTF-8 1 MiB 境界（日本語マルチバイト含む）
    const padUnit = "あ"; // 3 bytes UTF-8
    const baseWrap = '{"a":"';
    const endWrap = '"}';
    const overhead = utf8ByteLength(baseWrap + endWrap);
    const exact1MiB = `${baseWrap}${"a".repeat(DELIVERY_QC_MAX_JSON_BYTES - overhead)}${endWrap}`;
    expect(utf8ByteLength(exact1MiB)).toBe(DELIVERY_QC_MAX_JSON_BYTES);
    expect(prevalidateJsonSafety(exact1MiB).ok).toBe(true);
    const over1Byte = `${baseWrap}${padUnit.repeat(Math.ceil((DELIVERY_QC_MAX_JSON_BYTES - overhead + 1) / 3))}${endWrap}`;
    expect(utf8ByteLength(over1Byte)).toBeGreaterThan(DELIVERY_QC_MAX_JSON_BYTES);
    expect(prevalidateJsonSafety(over1Byte).ok).toBe(false);

    // 深さ 17 / ノード 10,001 / 重複キー / 制御文字キー / \uXXXX プロトタイプ汚染キー
    const deep17 = `${"[".repeat(17)}1${"]".repeat(17)}`;
    expect(prevalidateJsonSafety(deep17).ok).toBe(false);
    const nodes10001 = `[${Array(10_000).fill(0).join(",")}]`;
    expect(prevalidateJsonSafety(nodes10001).ok).toBe(false);
    expect(prevalidateJsonSafety('{"a":1,"a":2}').ok).toBe(false);
    expect(prevalidateJsonSafety('{"__proto__":{}}').ok).toBe(false);
    expect(prevalidateJsonSafety('{"\\u005f\\u005fproto\\u005f\\u005f":{}}').ok).toBe(false);
    expect(prevalidateJsonSafety('{"constructor":{}}').ok).toBe(false);
    expect(prevalidateJsonSafety('{"prototype":{}}').ok).toBe(false);
    expect(prevalidateJsonSafety('{"a\\u0007b":1}').ok).toBe(false);

    // 配列内の 1 件だけが不正 -> 原子的に全拒否（既存不変）
    const partialBad = JSON.stringify({
      schema: DELIVERY_QC_PROFILE_PACK_SCHEMA,
      version: DELIVERY_QC_PROFILE_PACK_VERSION,
      profiles: [
        { name: "正常新基準", thresholds: baseTh },
        { name: "不正基準", thresholds: { ...baseTh, maxCps: -5 } },
      ],
    });
    const atomicRes = importDeliveryQcProfilePackJson(existing, partialBad, "skip");
    expect(atomicRes.ok).toBe(false);
    expect(atomicRes.nextProfiles).toEqual(existing);

    // overwrite で既定名衝突拒否
    const builtInCollision = JSON.stringify({
      schema: DELIVERY_QC_PROFILE_PACK_SCHEMA,
      version: DELIVERY_QC_PROFILE_PACK_VERSION,
      profiles: [{ name: getBuiltInQcPreset("youtube_standard").name, thresholds: baseTh }],
    });
    expect(importDeliveryQcProfilePackJson(existing, builtInCollision, "overwrite").ok).toBe(false);

    // rename 結果が 64 件超 -> 原子的に拒否
    let full64: readonly DeliveryQcProfile[] = [];
    for (let i = 0; i < 64; i += 1) {
      const r = createCustomQcProfile(full64, { name: `B${i}`, thresholds: baseTh });
      if (r.ok) full64 = r.nextProfiles;
    }
    const over64Pack = JSON.stringify({
      schema: DELIVERY_QC_PROFILE_PACK_SCHEMA,
      version: DELIVERY_QC_PROFILE_PACK_VERSION,
      profiles: [{ name: "B0", thresholds: baseTh }],
    });
    expect(importDeliveryQcProfilePackJson(full64, over64Pack, "rename").ok).toBe(false);
  });

  it("シナリオ 5: 新規 3 ファイル・ExportModal のテーマトークン厳守＆未定義 CSS 変数ゼロ", () => {
    const themeCss = readFileSync(path.join(REPO_ROOT, "src/styles/theme.css"), "utf8");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);

    for (const rel of [
      "src/features/topbar/deliveryQcEngine.ts",
      "src/features/topbar/deliveryQcStore.ts",
      "src/features/topbar/DeliveryQcPanel.tsx",
    ]) {
      const src = readFileSync(path.join(REPO_ROOT, rel), "utf8");
      const usedVars = src.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
      expect(usedVars.map((m) => m.slice(4, -1)).filter((n) => !definedVars.has(n))).toEqual([]);
      expect(src).not.toMatch(/rgba\(/i);
      expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
      expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
      expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
      expect(src).not.toContain("text-white");
      expect(src).not.toContain("--text-muted");
      if (rel.endsWith(".tsx")) {
        expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(src).toContain("isImeComposingStudioKey");
        expect(src).toContain("registerModalEscapeHandler");
        expect(src).toContain("clearTimeout");
        expect(src).toContain("URL.revokeObjectURL");
      }
    }
  });
});
