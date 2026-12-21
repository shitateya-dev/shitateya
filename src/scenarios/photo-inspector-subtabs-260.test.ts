import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  PHOTO_INSPECTOR_CATEGORIES,
  PhotoInspector,
  type PhotoInspectorExtendedSectionId,
} from "../features/inspector/PhotoInspector";
import { PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import { photoProActions } from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noopAsync = async () => {};
  return {
    clientMode: "web",
    workspace: "photo",
    setWorkspace: () => {},
    activeStudioMode: "photo",
    setActiveStudioMode: () => {},
    density: "laptop",
    compactDrawer: "none",
    setCompactDrawer: () => {},
    docksHidden: false,
    setDocksHidden: () => {},
    project,
    timeline: null,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: () => {},
    selectedClipId: null,
    setSelectedClipId: () => {},
    selectedClipIds: [],
    setSelectedClipIds: () => {},
    activeTool: "select",
    setActiveTool: () => {},
    timelineTool: "select",
    setTimelineTool: () => {},
    timelineZoom: 1,
    setTimelineZoom: () => {},
    magneticSnap: true,
    setMagneticSnap: () => {},
    activeTrackId: null,
    setActiveTrackId: () => {},
    timelineSelection: null,
    setTimelineSelection: () => {},
    zoom: 1,
    setZoom: () => {},
    fitMode: true,
    setFitMode: () => {},
    showRulers: true,
    setShowRulers: () => {},
    compareBefore: false,
    setCompareBefore: () => {},
    playing: false,
    setPlaying: () => {},
    playheadMs: 0,
    setPlayheadMs: () => {},
    inPointMs: null,
    setInPointMs: () => {},
    outPointMs: null,
    setOutPointMs: () => {},
    cursorInfo: null,
    setCursorInfo: () => {},
    histogram: null,
    setHistogram: () => {},
    loadedImages: new Map(),
    exportModalOpen: false,
    setExportModalOpen: () => {},
    busy: false,
    error: null,
    clearError: () => {},
    createNewProject: noopAsync,
    openProjectFromFile: noopAsync,
    saveProject: noopAsync,
    addImageFromFile: noopAsync,
    addImageViaDialog: noopAsync,
    importPsdFromFile: noopAsync,
    importPsdViaDialog: noopAsync,
    addLayerQuick: noopAsync,
    deleteLayer: noopAsync,
    setLayerVisibility: noopAsync,
    setLayerOpacity: noopAsync,
    setLayerBlendMode: noopAsync,
    reorderLayers: noopAsync,
    applyMasterAdjustment: noopAsync,
    applyColorWheels: noopAsync,
    applyCrop: noopAsync,
    addTimelineClip: noopAsync,
    moveTimelineClip: noopAsync,
    trimTimelineClip: noopAsync,
    splitTimelineClip: noopAsync,
    deleteTimelineClip: noopAsync,
    addSubtitleCue: noopAsync,
    setAudioGain: noopAsync,
    setMixPreset: noopAsync,
    applyTimelineColorGrade: noopAsync,
    applyTimelineColorWheels: noopAsync,
    addMediaTrack: noopAsync,
    toggleTrackMute: noopAsync,
    toggleTrackSolo: noopAsync,
    toggleTrackLock: noopAsync,
    rippleDeleteClip: noopAsync,
    addTimelineMarker: noopAsync,
    removeTimelineMarker: noopAsync,
    toggleTimelineMarker: noopAsync,
    clearTimelineMarkers: noopAsync,
    undo: noopAsync,
    redo: noopAsync,
    exportAsset: async () => null,
    ...overrides,
  } as unknown as StudioStateController;
}

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Issue #260: Photo 効果・変形サブタブとセクション見出しの重なり解消・上部情報欄の日本語表記統一シナリオ", () => {
  it("シナリオ 1: 効果・変形カテゴリの 5 項目（ゆがみ補正・自動選択等）や全展開を開いた際、上部切替ナビがスクロール領域の外側に固定分離され見出しが一切隠れない", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_Subtabs_260",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "人物写真.png",
      kind: "image",
      sourcePath: "/samples/portrait.png",
    });

    const effectsCategory = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCategory?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const cases: Array<{
      density: "laptop" | "desktop";
      section: PhotoInspectorExtendedSectionId | "all";
      expectedHeading: string;
      expectedSectionTestId: string;
    }> = [
      {
        density: "laptop",
        section: "liquify",
        expectedHeading: "ゆがみ補正",
        expectedSectionTestId: "photo-inspector-liquify-section",
      },
      {
        density: "desktop",
        section: "liquify",
        expectedHeading: "ゆがみ補正",
        expectedSectionTestId: "photo-inspector-liquify-section",
      },
      {
        density: "laptop",
        section: "magicWand",
        expectedHeading: "自動選択・境界調整",
        expectedSectionTestId: "photo-inspector-magic-wand-section",
      },
      {
        density: "desktop",
        section: "magicWand",
        expectedHeading: "自動選択・境界調整",
        expectedSectionTestId: "photo-inspector-magic-wand-section",
      },
      {
        density: "laptop",
        section: "all",
        expectedHeading: "ゆがみ補正",
        expectedSectionTestId: "photo-inspector-liquify-section",
      },
    ];

    for (const testCase of cases) {
      const studio = buildMockStudioController(project, { density: testCase.density });
      const html = renderToStaticMarkup(
        createElement(PhotoInspector, { studio, initialOpenSection: testCase.section }),
      );

      // ルートコンテナは縦 flex＋overflow-hidden とし、直接スクロールしない
      const rootTagMatch = html.match(/<section[^>]*data-testid="photo-inspector"[^>]*>/);
      expect(rootTagMatch).not.toBeNull();
      expect(rootTagMatch?.[0]).toContain("flex-col");
      expect(rootTagMatch?.[0]).toContain("overflow-hidden");
      expect(rootTagMatch?.[0]).not.toContain("overflow-y-auto");

      // 上部ヘッダーは sticky ではなく shrink-0 で独立配置される
      const headerTagMatch = html.match(/<div[^>]*data-testid="photo-inspector-header"[^>]*>/);
      expect(headerTagMatch).not.toBeNull();
      expect(headerTagMatch?.[0]).toContain("shrink-0");
      expect(headerTagMatch?.[0]).not.toContain("sticky");

      // セクション群は専用の独立スクロール領域に収まり、固定値 scroll-mt-[56px] に依存しない
      const scrollAreaTagMatch = html.match(
        /<div[^>]*data-testid="photo-inspector-scroll-area"[^>]*>/,
      );
      expect(scrollAreaTagMatch).not.toBeNull();
      expect(scrollAreaTagMatch?.[0]).toContain("flex-1");
      expect(scrollAreaTagMatch?.[0]).toContain("overflow-y-auto");
      expect(html).not.toContain("scroll-mt-[56px]");

      // DOM 順序：ヘッダー（カテゴリタブ＋ピル群）の直後にスクロール領域があり、その中に見出しセクションが存在する
      const headerIdx = html.indexOf('data-testid="photo-inspector-header"');
      const pillsIdx = html.indexOf('data-testid="photo-inspector-section-pills"');
      const scrollAreaIdx = html.indexOf('data-testid="photo-inspector-scroll-area"');
      const sectionIdx = html.indexOf(`data-testid="${testCase.expectedSectionTestId}"`);
      expect(headerIdx).toBeGreaterThan(-1);
      expect(pillsIdx).toBeGreaterThan(headerIdx);
      expect(scrollAreaIdx).toBeGreaterThan(pillsIdx);
      expect(sectionIdx).toBeGreaterThan(scrollAreaIdx);

      // 対象セクションが見出し文字ごと可視状態で描画される
      expect(html).toContain(testCase.expectedHeading);
      expect(html).toMatch(
        new RegExp(
          `data-testid="${testCase.expectedSectionTestId}"[^>]*data-inspector-section-visible="true"`,
        ),
      );
    }
  });

  it("シナリオ 2: Photo 上部オプションバーのキャンバス情報欄が下部ステータスバーと統一された「32bit 高精度」を表示し、生の Linear f32 を露出しない", async () => {
    const client = createBrowserStudioClient();
    const empty1080p = await client.createProject({
      name: "Photo_OptionBar_1080p_260",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const empty720p = await client.createProject({
      name: "Photo_OptionBar_720p_260",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });

    for (const [project, density] of [
      [empty1080p, "desktop"],
      [empty720p, "laptop"],
    ] as const) {
      const studio = buildMockStudioController(project, { density });
      const optionBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));

      expect(optionBarHtml).toContain('data-testid="photo-option-bar-canvas-summary"');
      expect(optionBarHtml).toContain(
        `${project.canvas.width} × ${project.canvas.height} px · 32bit 高精度 非破壊合成`,
      );
      expect(optionBarHtml).not.toContain("Linear f32");
    }
  });
});
