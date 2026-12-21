import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import {
  applyStyleToAllCues,
  countOverlappingSubtitlePairs,
  detectSubtitleFormat,
  exportSubtitlesToAss,
  exportSubtitlesToSrt,
  exportSubtitlesToVtt,
  parseSubtitleFile,
  resolveSubtitleOverlaps,
  shiftSubtitleCuesTiming,
} from "../features/timeline/subtitleFileCodec";
import type {
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  SubtitleStyleDto,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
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
      version: "0.0.8",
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
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    setTrackAudioMix: asyncNoop,
    setClipAudioMix: asyncNoop,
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
    playheadMs: 1500,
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
    selectedTrackId: "sub_1",
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: project.mediaPool,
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
    exportPhotoPsd: async () => null,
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

describe("Issue #129: プロ向け字幕制作ワークフロー（SRT/VTT/ASS 往復・全字幕スタイル一括適用・オフセット＆重なり整理）利用者シナリオ", () => {
  it("シナリオ 1: BOM・CRLF・複数行を含む SRT / WebVTT / ASS 形式の外部字幕を読み込み、不正行を弾きつつ SRT / WebVTT へ再書き出ししてもタイムコードと本文が往復一致する", () => {
    // 1. UTF-8 BOM + CRLF + 複数行 + 不正タイムコード（終了 <= 開始）を含む SRT
    const rawSrt = [
      "\uFEFF1",
      "00:00:01,250 --> 00:00:03,800",
      "こんにちは、Shitateya です。",
      "2行目のテロップもそのまま保持します。",
      "",
      "2",
      "00:00:05,000 --> 00:00:04,000",
      "逆転タイムコードの無効行",
      "",
      "3",
      "00:00:04,500 --> 00:00:08,125",
      "タイムコードと複数行が正確に往復します。",
    ].join("\r\n");

    expect(detectSubtitleFormat(rawSrt, "interview.srt")).toBe("srt");
    const srtParsed = parseSubtitleFile(rawSrt, { fileName: "interview.srt" });
    expect(srtParsed.format).toBe("srt");
    expect(srtParsed.cues).toHaveLength(2);
    expect(srtParsed.skippedCount).toBe(1);
    expect(srtParsed.warnings).toHaveLength(1);
    expect(srtParsed.cues[0]).toMatchObject({
      startMs: 1250,
      endMs: 3800,
      text: "こんにちは、Shitateya です。\n2行目のテロップもそのまま保持します。",
    });
    expect(srtParsed.cues[1]).toMatchObject({
      startMs: 4500,
      endMs: 8125,
      text: "タイムコードと複数行が正確に往復します。",
    });

    // SRT 書き出し → 再読込で完全往復一致
    const exportedSrt = exportSubtitlesToSrt(srtParsed.cues);
    const srtRoundtrip = parseSubtitleFile(exportedSrt, { format: "srt" });
    expect(srtRoundtrip.skippedCount).toBe(0);
    expect(srtRoundtrip.cues.map(({ startMs, endMs, text }) => ({ startMs, endMs, text }))).toEqual(
      srtParsed.cues.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    );

    // WebVTT 書き出し → 再読込で完全往復一致
    const exportedVtt = exportSubtitlesToVtt(srtParsed.cues);
    expect(exportedVtt.startsWith("WEBVTT\n\n")).toBe(true);
    const vttRoundtrip = parseSubtitleFile(exportedVtt, { fileName: "export.vtt" });
    expect(vttRoundtrip.format).toBe("vtt");
    expect(vttRoundtrip.skippedCount).toBe(0);
    expect(vttRoundtrip.cues.map(({ startMs, endMs, text }) => ({ startMs, endMs, text }))).toEqual(
      srtParsed.cues.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    );

    // 2. WebVTT 独自構文（NOTE コメント・STYLE ブロック・MM:SS.mmm 短縮時刻・cue settings）
    const rawVtt = [
      "\uFEFFWEBVTT - 解説動画",
      "",
      "NOTE 制作者メモは読み飛ばす",
      "",
      "STYLE",
      "::cue { color: white; }",
      "",
      "intro-1",
      "00:01.500 --> 00:04.250 align:center line:85%",
      "短縮形式タイムコードの1行目",
      "WebVTTの2行目",
      "",
      "00:01:02.050 --> 00:01:05.750",
      "1分超えの字幕キュー",
    ].join("\r\n");

    const vttParsed = parseSubtitleFile(rawVtt);
    expect(vttParsed.format).toBe("vtt");
    expect(vttParsed.skippedCount).toBe(0);
    expect(vttParsed.cues).toHaveLength(2);
    expect(vttParsed.cues[0]).toMatchObject({
      startMs: 1500,
      endMs: 4250,
      text: "短縮形式タイムコードの1行目\nWebVTTの2行目",
    });
    expect(vttParsed.cues[1]).toMatchObject({
      startMs: 62_050,
      endMs: 65_750,
      text: "1分超えの字幕キュー",
    });

    // 3. ASS 字幕（[Events]・override タグ {\an8}・\N 改行・本文内カンマ）
    const rawAss = [
      "\uFEFF[Script Info]",
      "Title: Demo Episode",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.20,0:00:03.65,Default,,0,0,0,,{\\an8}見出しテロップ\\Nカンマ, も壊さず保持",
      "Dialogue: 0,0:00:04.00,0:00:06.50,Default,,0,0,0,,次のセリフ\\hスペース付き",
      "Dialogue: 0,0:00:08.00,0:00:07.00,Default,,0,0,0,,時刻逆転の無効行",
    ].join("\r\n");

    const assParsed = parseSubtitleFile(rawAss, { fileName: "episode.ass" });
    expect(assParsed.format).toBe("ass");
    expect(assParsed.cues).toHaveLength(2);
    expect(assParsed.skippedCount).toBe(1);
    expect(assParsed.cues[0]).toMatchObject({
      startMs: 1200,
      endMs: 3650,
      text: "見出しテロップ\nカンマ, も壊さず保持",
    });
    expect(assParsed.cues[1]).toMatchObject({
      startMs: 4000,
      endMs: 6500,
      text: "次のセリフ スペース付き",
    });

    // ASS 書き出し → 再読込でもセンチ秒精度で一致する
    const exportedAss = exportSubtitlesToAss(assParsed.cues, { title: "Roundtrip" });
    const assRoundtrip = parseSubtitleFile(exportedAss, { format: "ass" });
    expect(assRoundtrip.cues.map(({ startMs, endMs, text }) => ({ startMs, endMs, text }))).toEqual(
      assParsed.cues.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    );
  });

  it("シナリオ 2: 全字幕スタイル一括適用で書体・縁取り・背景帯が全キューへ統一され、一括時間シフトと重なり自動解消が破綻なく動作する", () => {
    const initialCues: SubtitleCueDto[] = [
      {
        id: "cue_1",
        startMs: 500,
        endMs: 3800,
        text: "1つ目の発話",
        style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Sans", fontSize: 36 },
      },
      {
        id: "cue_2",
        startMs: 3000,
        endMs: 6200,
        text: "1つ目と重なっている発話",
        style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Meiryo", colorHex: "#cccccc" },
      },
      {
        id: "cue_3",
        startMs: 3100,
        endMs: 4900,
        text: "直後に食い込んでいる発話",
        style: { ...DEFAULT_SUBTITLE_STYLE, position: "top", animation: "pop" },
      },
    ];

    // 1. 選択中スタイルを全字幕へ一括適用
    const unifiedStyle: SubtitleStyleDto = {
      fontFamily: "Noto Serif JP",
      fontSize: 54,
      fontWeight: 700,
      colorHex: "#fff5cc",
      outlineColorHex: "#1b2430",
      outlineWidth: 4.5,
      backgroundHex: "#101826",
      backgroundOpacity: 0.72,
      position: "bottom",
      offsetX: 0,
      offsetY: -12,
      letterSpacing: 0,
      animation: "fade",
    };

    const styled = applyStyleToAllCues(initialCues, unifiedStyle);
    expect(styled).toHaveLength(3);
    for (const cue of styled) {
      expect(cue.style).toEqual(unifiedStyle);
      expect(cue.style).not.toBe(unifiedStyle); // 各キューが独立コピーを持つ
    }
    // 元配列は非破壊のまま
    expect(initialCues[0].style.fontFamily).toBe("Sans");

    // 2. 全字幕の一括時間オフセット（+500ms 後ろへ / -1200ms 前へクランプ付き）
    const shiftedForward = shiftSubtitleCuesTiming(styled, 500);
    expect(shiftedForward.map((c) => [c.startMs, c.endMs])).toEqual([
      [1000, 4300],
      [3500, 6700],
      [3600, 5400],
    ]);

    const shiftedBackward = shiftSubtitleCuesTiming(styled, -1200);
    expect(shiftedBackward[0].startMs).toBe(0); // 0ms 未満へはクランプされる
    expect(shiftedBackward[0].endMs).toBe(2600);
    expect(shiftedBackward[1]).toMatchObject({ startMs: 1800, endMs: 5000 });
    expect(shiftedBackward[2]).toMatchObject({ startMs: 1900, endMs: 3700 });

    // 3. 重なり検知 → 重なり自動整理で全ペアの重複が 0 件になる
    expect(countOverlappingSubtitlePairs(shiftedForward)).toBe(2);
    const resolved = resolveSubtitleOverlaps(shiftedForward, { minGapMs: 50, minDurationMs: 200 });
    expect(resolved.adjustedCount).toBeGreaterThanOrEqual(2);
    expect(countOverlappingSubtitlePairs(resolved.cues)).toBe(0);

    for (let i = 0; i < resolved.cues.length; i += 1) {
      expect(resolved.cues[i].endMs - resolved.cues[i].startMs).toBeGreaterThanOrEqual(200);
      if (i > 0) {
        expect(resolved.cues[i].startMs).toBeGreaterThanOrEqual(resolved.cues[i - 1].endMs + 50);
      }
    }

    // 重なりがない状態で再実行すると変更件数 0 の冪等動作になる
    const secondPass = resolveSubtitleOverlaps(resolved.cues, { minGapMs: 50, minDurationMs: 200 });
    expect(secondPass.adjustedCount).toBe(0);
  });

  it("シナリオ 3: 拡張後の SubtitleInspectorTab が一括スタイル適用・ファイル選択読込・SRT/VTT 書き出し・オフセット調整・重なり整理を SSR 描画する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Subtitle Pro Workflow Demo",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_intro",
        startMs: 1000,
        endMs: 4200,
        text: "イントロの字幕",
        style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP", fontSize: 48 },
      },
    });
    const timeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_overlap",
        startMs: 3200,
        endMs: 6400,
        text: "重なり確認用の2件目字幕",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });

    const studio = buildMockStudio(project, timeline, {
      selectedSubtitleCueId: "cue_intro",
    });

    const html = renderToStaticMarkup(createElement(SubtitleInspectorTab, { studio }));

    // ファイル選択 input (.srt / .vtt / .ass) とドラッグ＆ドロップ読込ラベル
    expect(html).toContain('type="file"');
    expect(html).toContain('accept=".srt,.vtt,.ass,.txt"');
    expect(html).toContain("字幕ファイル読込（.srt / .vtt / .ass）");

    // ワンクリック書き出しボタン（SRT / VTT）
    expect(html).toContain("SRT 書き出し");
    expect(html).toContain("VTT 書き出し");

    // 全字幕スタイル一括適用ボタン＆書体セレクタ
    expect(html).toContain("このスタイルを全字幕へ一括適用");
    expect(html).toContain('aria-label="字幕書体"');
    expect(html).toContain("Noto Sans JP");

    // 一括時間オフセット調整＆重なり自動整理ボタン＋重なり件数バッジ
    expect(html).toContain("全字幕の時間オフセット調整（±ms）");
    expect(html).toContain('aria-label="全字幕オフセット (ms)"');
    expect(html).toContain("オフセット適用");
    expect(html).toContain("-500ms");
    expect(html).toContain("+500ms");
    expect(html).toContain("重なり字幕を自動整理");
    expect(html).toContain("重なり 1 件");

    // 既存 UI 要素の後方互換維持
    expect(html).toContain('aria-label="新規字幕テキスト"');
    expect(html).toContain('aria-label="選択字幕テキスト"');
    expect(html).toContain("イントロの字幕");
    expect(html).toContain("重なり確認用の2件目字幕");
  });
});
