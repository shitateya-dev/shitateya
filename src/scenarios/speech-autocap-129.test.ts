import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  applyAutoAlignedSubtitlesToTimeline,
  SpeechAutoCapSection,
  SubtitleInspectorTab,
} from "../features/timeline/SubtitleInspectorTab";
import {
  alignScriptLinesToSpeechRegions,
  computeJumpCutPlanFromSilence,
  decodeAudioFileToMonoPcm,
  detectSpeechRegionsFromPcm,
  type SpeechRegion,
} from "../features/timeline/speechSubtitleAligner";
import { countOverlappingSubtitlePairs } from "../features/timeline/subtitleFileCodec";
import type {
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildSyntheticBurstPcm(
  durationMs: number,
  sampleRate: number,
  bursts: readonly { startMs: number; endMs: number; amplitude: number; freqHz?: number }[],
): Float32Array {
  const totalSamples = Math.round((durationMs / 1000) * sampleRate);
  const samples = new Float32Array(totalSamples);
  for (const burst of bursts) {
    const startIdx = Math.max(0, Math.round((burst.startMs / 1000) * sampleRate));
    const endIdx = Math.min(totalSamples, Math.round((burst.endMs / 1000) * sampleRate));
    const freq = burst.freqHz ?? 440;
    for (let i = startIdx; i < endIdx; i += 1) {
      samples[i] = burst.amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    }
  }
  return samples;
}

function findElementByTestId(
  node: ReactNode,
  testId: string,
): ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = node.props as Record<string, unknown>;
  if (props["data-testid"] === testId) {
    return node as ReactElement<Record<string, unknown>>;
  }
  return findElementByTestId(props.children as ReactNode, testId);
}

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
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    setTrackAudioMix: asyncNoop,
    setClipAudioMix: asyncNoop,
    setClipMuted: asyncNoop,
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

async function createLiveSubtitleStudioFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Speech_AutoCap_Demo",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  let currentTimeline = await client.getTimeline(project.id);
  const upsertSpy = vi.fn<(cue: SubtitleCueDto) => Promise<void>>();

  const studio = buildMockStudio(project, currentTimeline, {
    setSelectedSubtitleCueId: (id: string | null) => {
      studio.selectedSubtitleCueId = id;
    },
    upsertSubtitleCue: async (cue: SubtitleCueDto) => {
      await upsertSpy(cue);
      const subtitleTrack = currentTimeline.tracks.find((t) => t.kind === "subtitle");
      if (!subtitleTrack) return;
      currentTimeline = await client.upsertSubtitleCue({
        projectId: project.id,
        trackId: subtitleTrack.id,
        cue,
      });
      studio.timeline = currentTimeline;
    },
    exportSubtitlesSrt: async () => {
      const subtitleTrack = currentTimeline.tracks.find((t) => t.kind === "subtitle");
      if (!subtitleTrack) return null;
      return client.exportSubtitlesSrt({
        projectId: project.id,
        trackId: subtitleTrack.id,
      });
    },
  });

  return {
    studio,
    upsertSpy,
    getSubtitleCues: () =>
      currentTimeline.tracks.find((t) => t.kind === "subtitle")?.subtitleCues ?? [],
  };
}

describe("Issue #129 Final: 音声発話区間検出・台本自動整列・無音カット試算ワークフロー利用者シナリオ", () => {
  it("シナリオ 1: 3 つの発話トーンと 2 つの無音区間（＋単発クリックノイズ）を含む合成 PCM 波形から、正確に 3 発話区間・2 無音区間を検出し、無音カット短縮時間を正確に算出する", async () => {
    const sampleRate = 16_000;
    const durationMs = 6000;

    // 3 つの明確な発話バースト + 無音区間内の 40ms 単発クリック（< minSpeechMs で除外されるべき）
    const pcm = buildSyntheticBurstPcm(durationMs, sampleRate, [
      { startMs: 100, endMs: 1100, amplitude: 0.5, freqHz: 440 },
      { startMs: 2300, endMs: 3400, amplitude: 0.45, freqHz: 520 },
      { startMs: 4100, endMs: 4140, amplitude: 0.35, freqHz: 1200 }, // 40ms brief click noise
      { startMs: 4900, endMs: 5900, amplitude: 0.6, freqHz: 380 },
    ]);

    const analysis = detectSpeechRegionsFromPcm(pcm, sampleRate, {
      thresholdDb: -32,
      minSpeechMs: 180,
      minSilenceMs: 300,
      padMs: 50,
    });

    expect(analysis.durationMs).toBe(6000);
    expect(analysis.speechRegions).toHaveLength(3);
    expect(analysis.silenceRegions).toHaveLength(2);

    // 各発話区間が前後 50ms パディング付きで正確に検出され、音圧 dBFS も妥当な範囲にあること
    expect(analysis.speechRegions[0]).toMatchObject({ startMs: 50, endMs: 1150 });
    expect(analysis.speechRegions[1]).toMatchObject({ startMs: 2250, endMs: 3450 });
    expect(analysis.speechRegions[2]).toMatchObject({ startMs: 4850, endMs: 5950 });
    for (const region of analysis.speechRegions) {
      expect(region.peakDb).toBeGreaterThan(-10);
      expect(region.peakDb).toBeLessThanOrEqual(0);
      expect(region.avgDb).toBeGreaterThan(-15);
      expect(region.avgDb).toBeLessThan(region.peakDb);
    }

    // 2 つの無音ギャップ（1150..2250 = 1100ms、3450..4850 = 1400ms）
    expect(analysis.silenceRegions[0]).toEqual({
      startMs: 1150,
      endMs: 2250,
      durationMs: 1100,
    });
    expect(analysis.silenceRegions[1]).toEqual({
      startMs: 3450,
      endMs: 4850,
      durationMs: 1400,
    });

    // DaVinci 風無音カット試算（各無音につき 250ms の息継ぎを残す → 850ms + 1150ms = 2000ms 短縮）
    const jumpCut = computeJumpCutPlanFromSilence(
      analysis.durationMs,
      analysis.silenceRegions,
      250,
    );
    expect(jumpCut.trimRanges).toHaveLength(2);
    expect(jumpCut.totalSavedMs).toBe(2000);
    expect(jumpCut.trimmedDurationMs).toBe(4000);
    expect(jumpCut.savedRatio).toBeCloseTo(2000 / 6000, 4);
    expect(jumpCut.summaryLabel).toBe("無音カットで 2.0秒 短縮");

    // Web Audio API デコーダ（ステレオ→モノラル合成）と非対応環境でのフォールバック
    const decoded = await decodeAudioFileToMonoPcm(
      { arrayBuffer: async () => new ArrayBuffer(16) },
      {
        createAudioContext: () => ({
          decodeAudioData: async () => ({
            sampleRate,
            numberOfChannels: 2,
            getChannelData: () => pcm,
          }),
          close: vi.fn(),
        }),
      },
    );
    expect(decoded).not.toBeNull();
    expect(decoded?.sampleRate).toBe(sampleRate);
    expect(decoded?.durationMs).toBe(6000);
    expect(decoded?.samples.length).toBe(pcm.length);

    const unavailable = await decodeAudioFileToMonoPcm(
      { arrayBuffer: async () => new ArrayBuffer(8) },
      { createAudioContext: () => null },
    );
    expect(unavailable).toBeNull();
  });

  it("シナリオ 2: 複数行の日本語台本を貼り付けると、検出済み発話区間へ決定論的に整列され、1行最大文字数での自然な折り返しと重なりゼロが保証される", () => {
    const regions: SpeechRegion[] = [
      { startMs: 50, endMs: 1150, peakDb: -6.0, avgDb: -9.5 },
      { startMs: 2250, endMs: 3450, peakDb: -6.9, avgDb: -10.3 },
      { startMs: 4850, endMs: 5950, peakDb: -4.4, avgDb: -7.9 },
    ];

    const script = [
      "こんにちは、Shitateyaです。",
      "今日は音声の発話区間から自動でテロップを並べて、長いセリフも読みやすく折り返す手順を紹介します！",
      "さっそくタイムラインへ配置してみましょう。",
    ].join("\n");

    const firstRun = alignScriptLinesToSpeechRegions(script, regions, {
      maxCharsPerLine: 14,
      baseStyle: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP" },
    });
    const secondRun = alignScriptLinesToSpeechRegions(script, regions, {
      maxCharsPerLine: 14,
      baseStyle: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP" },
    });

    // 決定論的出力 & 3 発話区間へ 1 対 1 整列
    expect(firstRun).toEqual(secondRun);
    expect(firstRun).toHaveLength(3);
    expect(firstRun.map((c) => [c.startMs, c.endMs])).toEqual([
      [50, 1150],
      [2250, 3450],
      [4850, 5950],
    ]);

    // 長い 2 文目が 14 文字以内で折り返され、行頭禁則（句読点始まり）も避けられていること
    expect(firstRun[1].text).toContain("\n");
    for (const cue of firstRun) {
      for (const line of cue.text.split("\n")) {
        expect(Array.from(line).length).toBeLessThanOrEqual(14);
        expect(/^[。、！？]/.test(line)).toBe(false);
      }
    }

    // 重なりゼロ（countOverlappingSubtitlePairs === 0）
    expect(countOverlappingSubtitlePairs(firstRun)).toBe(0);

    // 発話区間より文数が多いケース（5 文 → 3 発話区間）でも全区間内で比例分割・重なりゼロ
    const denseScript =
      "一文目です。二文目です！三文目はこちらです。四文目も続けます。最後が五文目です。";
    const denseCues = alignScriptLinesToSpeechRegions(denseScript, regions, {
      maxCharsPerLine: 16,
    });
    expect(denseCues).toHaveLength(5);
    expect(countOverlappingSubtitlePairs(denseCues)).toBe(0);
    expect(denseCues[0].startMs).toBeGreaterThanOrEqual(regions[0].startMs);
    expect(denseCues[denseCues.length - 1].endMs).toBeLessThanOrEqual(regions[2].endMs);

    // 音声未読込（発話区間 0 件）の場合はタイムライン尺へ均等・比例配置されること
    const fallbackCues = alignScriptLinesToSpeechRegions(script, [], {
      defaultDurationMs: 9000,
      maxCharsPerLine: 16,
    });
    expect(fallbackCues).toHaveLength(3);
    expect(fallbackCues[0].startMs).toBe(0);
    expect(fallbackCues[fallbackCues.length - 1].endMs).toBe(9000);
    expect(countOverlappingSubtitlePairs(fallbackCues)).toBe(0);
  });

  it("シナリオ 3: SubtitleInspectorTab の「音声から自動字幕配置」パネルから一括生成を実行すると、整列済み全字幕がエラーなくタイムラインへ配置され SRT 書き出しにも反映される", async () => {
    const { studio, upsertSpy, getSubtitleCues } = await createLiveSubtitleStudioFixture();

    const sampleRate = 16_000;
    const pcm = buildSyntheticBurstPcm(6000, sampleRate, [
      { startMs: 100, endMs: 1100, amplitude: 0.5 },
      { startMs: 2300, endMs: 3400, amplitude: 0.5 },
      { startMs: 4900, endMs: 5900, amplitude: 0.5 },
    ]);
    const speechAnalysis = detectSpeechRegionsFromPcm(pcm, sampleRate, {
      thresholdDb: -35,
      minSpeechMs: 180,
      minSilenceMs: 280,
      padMs: 50,
    });
    const jumpCutPlan = computeJumpCutPlanFromSilence(
      speechAnalysis.durationMs,
      speechAnalysis.silenceRegions,
      250,
    );
    const scriptText = [
      "オープニングの挨拶です。",
      "ここから本編のポイントを分かりやすく詳しく解説します！",
      "ご視聴ありがとうございました。",
    ].join("\n");

    // 1. 既定では折りたたみ状態で「音声から自動字幕配置（台本整列・無音検出）」見出しが描画される
    const collapsedHtml = renderToStaticMarkup(createElement(SubtitleInspectorTab, { studio }));
    expect(collapsedHtml).toContain('data-testid="speech-autocap-toggle"');
    expect(collapsedHtml).toContain("音声から自動字幕配置（台本整列・無音検出）");
    expect(collapsedHtml).toContain('aria-expanded="false"');

    // 2. パネル展開時：台本入力・しきい値/最小無音/1行最大文字数・解析ボタン・発話＆無音カットプレビュー・生成ボタンが描画される
    const expandedHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, {
        studio,
        initialAutoCapOpen: true,
        initialAutoCapScript: scriptText,
        initialSpeechAnalysis: speechAnalysis,
      }),
    );
    expect(expandedHtml).toContain('data-testid="speech-autocap-panel"');
    expect(expandedHtml).toContain('data-testid="speech-autocap-script"');
    expect(expandedHtml).toContain("しきい値 (dB)");
    expect(expandedHtml).toContain("最小無音 (ms)");
    expect(expandedHtml).toContain("1行最大文字数");
    expect(expandedHtml).toContain("音声ファイルから発話区間を解析");
    expect(expandedHtml).toContain("発話区間 3 件 / 無音 2 件");
    expect(expandedHtml).toContain(jumpCutPlan.summaryLabel);
    expect(expandedHtml).toContain('data-testid="speech-autocap-generate-btn"');
    expect(expandedHtml).toContain("字幕を一括生成してタイムラインへ配置");

    // 3. パネル内の「字幕を一括生成してタイムラインへ配置」ボタンをクリックして全字幕を挿入
    const alignedCues = alignScriptLinesToSpeechRegions(scriptText, speechAnalysis.speechRegions, {
      maxCharsPerLine: 16,
      baseStyle: DEFAULT_SUBTITLE_STYLE,
    });

    let pendingInsert: Promise<unknown> | null = null;
    const sectionTree = SpeechAutoCapSection({
      open: true,
      onToggleOpen: () => {},
      scriptText,
      onChangeScriptText: () => {},
      thresholdDb: -35,
      onChangeThresholdDb: () => {},
      minSilenceMs: 280,
      onChangeMinSilenceMs: () => {},
      maxCharsPerLine: 16,
      onChangeMaxCharsPerLine: () => {},
      analyzedFileName: "narration.wav",
      speechAnalysis,
      jumpCutPlan,
      fallbackDurationMs: 6000,
      previewCues: alignedCues,
      statusMessage: null,
      busy: false,
      canGenerate: true,
      onTriggerAudioSelect: () => {},
      onGenerate: () => {
        pendingInsert = applyAutoAlignedSubtitlesToTimeline(studio, alignedCues, {
          usedSpeechRegions: true,
          jumpCutSummary: jumpCutPlan.summaryLabel,
        });
      },
    });

    const generateButton = findElementByTestId(sectionTree, "speech-autocap-generate-btn");
    expect(generateButton).not.toBeNull();
    if (!generateButton) {
      throw new Error("speech-autocap-generate-btn not found");
    }
    expect(generateButton.props.disabled).toBe(false);

    // クリック発火
    (generateButton.props.onClick as () => void)();
    const insertResult = (await pendingInsert) as Awaited<
      ReturnType<typeof applyAutoAlignedSubtitlesToTimeline>
    >;

    expect(insertResult).not.toBeNull();
    expect(insertResult?.usedSpeechRegions).toBe(true);
    expect(insertResult?.cues).toHaveLength(3);
    expect(insertResult?.notice).toContain("3 件の字幕をタイムラインへ配置しました");
    expect(insertResult?.notice).toContain("無音カットで 2.0秒 短縮");

    // studio.upsertSubtitleCue が全 3 件に対して呼ばれ、タイムライン字幕トラックへ重複ゼロで配置されていること
    expect(upsertSpy).toHaveBeenCalledTimes(3);
    const liveCues = getSubtitleCues();
    expect(liveCues).toHaveLength(3);
    expect(countOverlappingSubtitlePairs(liveCues)).toBe(0);
    expect(liveCues[0]).toMatchObject({
      startMs: 50,
      endMs: 1150,
      text: "オープニングの挨拶です。",
    });
    expect(liveCues[1].startMs).toBe(2250);
    expect(liveCues[1].endMs).toBe(3450);
    expect(liveCues[1].text).toContain("\n");
    expect(liveCues[2]).toMatchObject({
      startMs: 4850,
      endMs: 5950,
      text: "ご視聴ありがとうございました。",
    });
    expect(studio.selectedSubtitleCueId).toBe(liveCues[0].id);

    // 配置後の字幕編集ビューおよび SRT 書き出しへそのまま反映されること
    const postInsertHtml = renderToStaticMarkup(createElement(SubtitleInspectorTab, { studio }));
    expect(postInsertHtml).toContain("字幕編集 (3)");
    expect(postInsertHtml).toContain("オープニングの挨拶です。");

    const srt = await studio.exportSubtitlesSrt();
    expect(srt).toContain("00:00:00,050 --> 00:00:01,150");
    expect(srt).toContain("オープニングの挨拶です。");
    expect(srt).toContain("ご視聴ありがとうございました。");
  });
});
