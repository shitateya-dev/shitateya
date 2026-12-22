import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { SnsBatchExportModal } from "../features/photo/SnsBatchExportModal";
import {
  buildSnsVariantFilename,
  buildZipArchive,
  computeCrc32,
  computeSnsVariantLayout,
  createCustomSnsVariant,
  createDefaultSnsVariants,
  formatSnsAspectLabel,
  inspectZipArchive,
  renderSnsVariantImageData,
  renderSnsVariantToCanvas,
  type SnsRgbaBuffer,
  type SnsVariantConfig,
} from "../features/photo/snsBatchExportEngine";
import { ExportModal } from "../features/topbar/ExportModal";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

/**
 * Generates an asymmetric 3-band campaign test card (16:9 by default):
 * - Left third   (x < 1/3): Red   (235, 35, 40)
 * - Middle third (1/3..2/3): Green (35, 210, 65)
 * - Right third  (x >= 2/3): Blue  (40, 85, 240)
 */
function createThreeBandTestCard(width: number, height: number): SnsRgbaBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  const t1 = width / 3;
  const t2 = (width * 2) / 3;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (x < t1) {
        data[idx] = 235;
        data[idx + 1] = 35;
        data[idx + 2] = 40;
      } else if (x < t2) {
        data[idx] = 35;
        data[idx + 1] = 210;
        data[idx + 2] = 65;
      } else {
        data[idx] = 40;
        data[idx + 1] = 85;
        data[idx + 2] = 240;
      }
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function readPixel(buf: SnsRgbaBuffer, x: number, y: number): [number, number, number, number] {
  const cx = Math.max(0, Math.min(buf.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(buf.height - 1, Math.round(y)));
  const idx = (cy * buf.width + cx) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

function hashRgba(data: Uint8ClampedArray): string {
  let h = 2166136261;
  for (let i = 0; i < data.length; i += 1) {
    h ^= data[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function createMinimalStudioController(
  project: ProjectSnapshotDto_Serialize,
): StudioStateController {
  return {
    clientMode: "browser",
    appInfo: {
      appName: "Shitateya",
      version: "0.0.20",
      mode: "browser",
      ffmpegAvailable: false,
      mcpEnabled: false,
    },
    project,
    timeline: null,
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1920,
    statusMessage: "",
    lastError: null,
    isDirty: false,
    projectFilePath: null,
    syncStatus: {
      enabled: false,
      endpoint: "",
      connectedClients: 0,
      toolCount: 0,
      activeProjectId: project.id,
      lastEventAt: null,
    },
    syncEvents: [],
    exportModalOpen: true,
    setExportModalOpen: () => {},
    lastExportSummary: null,
    activeTool: "select",
    setActiveTool: () => {},
    zoom: 1,
    setZoom: () => {},
    fitMode: true,
    setFitMode: () => {},
    zoomIn: () => {},
    zoomOut: () => {},
    zoomFit: () => {},
    zoomActual: () => {},
    showSafeGuides: false,
    setShowSafeGuides: () => {},
    showRulers: false,
    setShowRulers: () => {},
    compareBefore: false,
    setCompareBefore: () => {},
    docksHidden: false,
    setDocksHidden: () => {},
    selectedLayerId: project.layers[0]?.id ?? null,
    setSelectedLayerId: () => {},
    histogram: null,
    setHistogram: () => {},
    cursorInfo: null,
    setCursorInfo: () => {},
    loadedImages: new Map(),
    timelineTool: "select",
    setTimelineTool: () => {},
    snapEnabled: true,
    setSnapEnabled: () => {},
    playheadMs: 0,
    setPlayheadMs: () => {},
    isPlaying: false,
    setIsPlaying: () => {},
    togglePlayback: () => {},
    stepFrames: () => {},
    loopPlayback: false,
    setLoopPlayback: () => {},
    timelineZoom: 1,
    setTimelineZoom: () => {},
    monitorAspectId: "landscape_16_9",
    setMonitorAspectId: () => {},
    previewScale: "full",
    setPreviewScale: () => {},
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: () => {},
    clearClipSelection: () => {},
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: () => {},
    mediaAssets: [],
    mediaPool: [],
    mediaThumbUrls: new Map(),
    compactDrawer: "inspector",
    setCompactDrawer: () => {},
    createNewProject: async () => {},
    openProject: async () => {},
    openExistingProject: async () => {},
    saveProject: async () => {},
    saveProjectAs: async () => {},
    saveCurrentProject: async () => {},
    switchWorkspace: async () => {},
    addMediaAssetsViaDialog: async () => {},
    addMediaAssetsFromPaths: async () => {},
    addMediaAssetsFromFiles: async () => {},
    removeMediaAsset: async () => {},
    addImageFromFile: async () => {},
    addImageViaDialog: async () => {},
    addLayerOfKind: async () => {},
    importPsdViaDialog: async () => {},
    importPsdFromFile: async () => {},
    updateLayer: async () => {},
    moveLayerOrder: async () => {},
    applyMasterAdjustment: async () => {},
    applyCrop: async () => {},
    undo: async () => {},
    redo: async () => {},
    exportPhotoImage: async () => null,
    addMediaItemToTimeline: async () => {},
    appendMediaClipsToTimeline: async () => {},
    splitSelectedClip: async () => {},
    deleteSelectedClip: async () => {},
    trimSelectedClip: async () => {},
    moveSelectedClip: async () => {},
    setSelectedClipOpacity: async () => {},
    setSelectedClipScale: async () => {},
    setSelectedClipFade: async () => {},
    setSelectedClipTransform: async () => {},
    setSelectedClipSpeed: async () => {},
    setSelectedClipVolume: async () => {},
    setSelectedClipBlendMode: async () => {},
    addSubtitleCue: async () => {},
    updateSubtitleCue: async () => {},
    deleteSubtitleCue: async () => {},
    exportTimelineVideo: async () => null,
  } as unknown as StudioStateController;
}

describe("Issue #440: Photo Multi-Size SNS Variant Preview & One-Click Batch Export Studio", () => {
  it("renders exact target pixel dimensions for all standard SNS aspect ratios", () => {
    const source = createThreeBandTestCard(320, 180);
    const variants = createDefaultSnsVariants();

    const expectedDims: Record<string, [number, number]> = {
      youtube_thumb: [1280, 720],
      instagram_feed: [1080, 1350],
      stories_reels: [1080, 1920],
      square_post: [1080, 1080],
      x_ogp_card: [1200, 630],
      x_post_16_9: [1600, 900],
    };

    for (const variant of variants) {
      const rendered = renderSnsVariantImageData(source, variant);
      const [expW, expH] = expectedDims[variant.id];
      expect(rendered.width).toBe(expW);
      expect(rendered.height).toBe(expH);
      expect(rendered.data.length).toBe(expW * expH * 4);
    }
  });

  it("shifts cover_crop framing accurately with focalX / focalY so faces or titles are never clipped", () => {
    const source = createThreeBandTestCard(240, 135);
    const stories = createDefaultSnsVariants().find((v) => v.id === "stories_reels");
    expect(stories).toBeDefined();
    if (!stories) return;

    // Preview-sized render keeps exact 9:16 ratio (108x192) for rapid deterministic assertions
    const leftFocus = renderSnsVariantImageData(
      source,
      { ...stories, fitMode: "cover_crop", focalX: 0.0, focalY: 0.5 },
      { previewMaxEdge: 192 },
    );
    const centerFocus = renderSnsVariantImageData(
      source,
      { ...stories, fitMode: "cover_crop", focalX: 0.5, focalY: 0.5 },
      { previewMaxEdge: 192 },
    );
    const rightFocus = renderSnsVariantImageData(
      source,
      { ...stories, fitMode: "cover_crop", focalX: 1.0, focalY: 0.5 },
      { previewMaxEdge: 192 },
    );

    const leftCenterPx = readPixel(leftFocus, leftFocus.width / 2, leftFocus.height / 2);
    const midCenterPx = readPixel(centerFocus, centerFocus.width / 2, centerFocus.height / 2);
    const rightCenterPx = readPixel(rightFocus, rightFocus.width / 2, rightFocus.height / 2);

    // Left focal shows Red band; Center focal shows Green band; Right focal shows Blue band
    expect(leftCenterPx[0]).toBeGreaterThan(200);
    expect(leftCenterPx[1]).toBeLessThan(70);

    expect(midCenterPx[1]).toBeGreaterThan(180);
    expect(midCenterPx[0]).toBeLessThan(70);

    expect(rightCenterPx[2]).toBeGreaterThan(200);
    expect(rightCenterPx[0]).toBeLessThan(70);

    expect(hashRgba(leftFocus.data)).not.toBe(hashRgba(centerFocus.data));
    expect(hashRgba(centerFocus.data)).not.toBe(hashRgba(rightFocus.data));
  });

  it("renders distinct real pixels for cover_crop, blur_fill, and solid_fill on vertical 9:16 output", () => {
    const source = createThreeBandTestCard(240, 135);
    const baseStories = createDefaultSnsVariants().find((v) => v.id === "stories_reels");
    expect(baseStories).toBeDefined();
    if (!baseStories) return;

    const coverBuf = renderSnsVariantImageData(
      source,
      { ...baseStories, fitMode: "cover_crop", focalX: 0.5, focalY: 0.5 },
      { previewMaxEdge: 192 },
    );
    const blurBuf = renderSnsVariantImageData(
      source,
      { ...baseStories, fitMode: "blur_fill", focalX: 0.5, focalY: 0.5, blurRadiusPx: 28 },
      { previewMaxEdge: 192 },
    );
    const solidBuf = renderSnsVariantImageData(
      source,
      {
        ...baseStories,
        fitMode: "solid_fill",
        focalX: 0.5,
        focalY: 0.5,
        backgroundColor: "#1E293B",
      },
      { previewMaxEdge: 192 },
    );

    // Solid fill top margin must be exact #1E293B (30, 41, 59)
    const solidTopMargin = readPixel(solidBuf, solidBuf.width / 2, 6);
    expect(solidTopMargin).toEqual([30, 41, 59, 255]);

    // Solid fill preserves full uncropped width in the middle band: left=Red, center=Green, right=Blue
    const solidMidLeft = readPixel(solidBuf, 8, solidBuf.height / 2);
    const solidMidCenter = readPixel(solidBuf, solidBuf.width / 2, solidBuf.height / 2);
    const solidMidRight = readPixel(solidBuf, solidBuf.width - 8, solidBuf.height / 2);
    expect(solidMidLeft[0]).toBeGreaterThan(200);
    expect(solidMidCenter[1]).toBeGreaterThan(180);
    expect(solidMidRight[2]).toBeGreaterThan(200);

    // Blur fill top margin must come from blurred image pixels (greenish-dark from center band, NOT #1E293B)
    const blurTopMargin = readPixel(blurBuf, blurBuf.width / 2, 6);
    expect(blurTopMargin[3]).toBe(255);
    expect(blurTopMargin[1]).toBeGreaterThan(blurTopMargin[0] + 35);
    expect(blurTopMargin).not.toEqual(solidTopMargin);

    // Shifting focalY in solid_fill moves the fitted design to the top edge
    const solidTopAligned = renderSnsVariantImageData(
      source,
      {
        ...baseStories,
        fitMode: "solid_fill",
        focalX: 0.5,
        focalY: 0.0,
        backgroundColor: "#1E293B",
      },
      { previewMaxEdge: 192 },
    );
    const topAlignedTopCenter = readPixel(solidTopAligned, solidTopAligned.width / 2, 10);
    const topAlignedBottomMargin = readPixel(
      solidTopAligned,
      solidTopAligned.width / 2,
      solidTopAligned.height - 8,
    );
    expect(topAlignedTopCenter[1]).toBeGreaterThan(180);
    expect(topAlignedBottomMargin).toEqual([30, 41, 59, 255]);

    // All three modes yield distinct real pixel buffers
    const hCover = hashRgba(coverBuf.data);
    const hBlur = hashRgba(blurBuf.data);
    const hSolid = hashRgba(solidBuf.data);
    expect(new Set([hCover, hBlur, hSolid]).size).toBe(3);

    // Layout metadata reports cropping vs letterboxing accurately
    const coverLayout = computeSnsVariantLayout(1920, 1080, 1080, 1920, {
      fitMode: "cover_crop",
      focalX: 0.5,
      focalY: 0.5,
    });
    const blurLayout = computeSnsVariantLayout(1920, 1080, 1080, 1920, {
      fitMode: "blur_fill",
      focalX: 0.5,
      focalY: 0.5,
    });
    expect(coverLayout.isCropped).toBe(true);
    expect(coverLayout.hasLetterbox).toBe(false);
    expect(blurLayout.isCropped).toBe(false);
    expect(blurLayout.hasLetterbox).toBe(true);
    expect(blurLayout.visibleAreaPct).toBe(100);
  });

  it("guarantees preview canvas pixels match pure renderer byte-for-byte (zero preview-only mismatch)", () => {
    const source = createThreeBandTestCard(160, 90);
    const variant: SnsVariantConfig = {
      ...createDefaultSnsVariants()[1], // instagram_feed 1080x1350
      fitMode: "blur_fill",
      focalX: 0.25,
      focalY: 0.75,
      blurRadiusPx: 20,
    };

    let putBuffer: Uint8ClampedArray | null = null;
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        putImageData: (img: { data: Uint8ClampedArray }) => {
          putBuffer = new Uint8ClampedArray(img.data);
        },
      }),
    } as unknown as HTMLCanvasElement;

    const canvasRendered = renderSnsVariantToCanvas(mockCanvas, source, variant, {
      previewMaxEdge: 160,
    });
    const engineRendered = renderSnsVariantImageData(source, variant, {
      previewMaxEdge: 160,
    });

    expect(canvasRendered).not.toBeNull();
    expect(putBuffer).not.toBeNull();
    expect(mockCanvas.width).toBe(engineRendered.width);
    expect(mockCanvas.height).toBe(engineRendered.height);
    expect(hashRgba(putBuffer as unknown as Uint8ClampedArray)).toBe(hashRgba(engineRendered.data));
  });

  it("builds a structurally valid Store-mode ZIP archive with exact IEEE CRC32 and byte-for-byte image payloads", () => {
    // IEEE 802.3 CRC-32 canonical test vector
    const standardVector = new TextEncoder().encode("123456789");
    expect(computeCrc32(standardVector)).toBe(0xcbf43926);

    // Simulated real encoded PNG / JPEG / WebP payloads with authentic file signatures
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const fakeJpg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
    ]);
    const fakeWebp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
      0x20,
    ]);

    const defaults = createDefaultSnsVariants();
    const files = [
      {
        name: buildSnsVariantFilename("春キャンペーン告知.png", defaults[0], "png"),
        bytes: fakePng,
      },
      {
        name: buildSnsVariantFilename("春キャンペーン告知", defaults[2], "jpeg"),
        bytes: fakeJpg,
      },
      {
        name: buildSnsVariantFilename("春キャンペーン告知", defaults[4], "webp"),
        bytes: fakeWebp,
      },
    ];

    expect(files[0].name).toBe("春キャンペーン告知_youtube_1280x720.png");
    expect(files[1].name).toBe("春キャンペーン告知_stories_reels_1080x1920.jpg");
    expect(files[2].name).toBe("春キャンペーン告知_x_ogp_1200x630.webp");

    const zipBytes = buildZipArchive(files);
    // Local file header signature PK\x03\x04
    expect(Array.from(zipBytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const inspected = inspectZipArchive(zipBytes);
    expect(inspected.entryCount).toBe(3);
    for (let i = 0; i < files.length; i += 1) {
      expect(inspected.entries[i].name).toBe(files[i].name);
      expect(inspected.entries[i].compressionMethod).toBe(0);
      expect(inspected.entries[i].compressedSize).toBe(files[i].bytes.length);
      expect(inspected.entries[i].uncompressedSize).toBe(files[i].bytes.length);
      expect(inspected.entries[i].crc32).toBe(computeCrc32(files[i].bytes));
      expect(Array.from(inspected.entries[i].bytes)).toEqual(Array.from(files[i].bytes));
    }
  });

  it("supports custom SNS dimensions and mounts cleanly in PhotoInspector, ExportModal, and SnsBatchExportModal", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "SNSキャンペーン",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundHex: "#141518",
      },
    });
    const studio = createMinimalStudioController(project);

    // Custom variant creation & aspect ratio labels
    expect(formatSnsAspectLabel(1200, 630)).toBe("1.91:1");
    expect(formatSnsAspectLabel(1080, 1920)).toBe("9:16");
    const custom1 = createCustomSnsVariant("広告バナー", 1200, 628, []);
    const custom2 = createCustomSnsVariant("広告バナー2", 1200, 628, [custom1.id]);
    expect(custom1.isCustom).toBe(true);
    expect(custom1.width).toBe(1200);
    expect(custom1.height).toBe(628);
    expect(custom2.id).not.toBe(custom1.id);

    // PhotoInspector preserves 4 categories and renders collapsed-by-default SNS batch <details>
    expect(PHOTO_INSPECTOR_CATEGORIES).toHaveLength(4);
    const inspectorHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    expect(inspectorHtml).toContain('data-testid="photo-inspector-sns-batch-section"');
    expect(inspectorHtml).toContain('data-testid="photo-inspector-open-sns-batch-btn"');
    expect(inspectorHtml).toMatch(
      /<details[^>]*data-testid="photo-inspector-sns-batch-section"[^>]*>/,
    );
    expect(inspectorHtml).not.toMatch(
      /<details[^>]*data-testid="photo-inspector-sns-batch-section"[^>]*open/,
    );

    // ExportModal Photo tab exposes clean multi-size SNS batch entry button
    const exportHtml = renderToStaticMarkup(
      createElement(ExportModal, { studio, initialTarget: "photo" }),
    );
    expect(exportHtml).toContain('data-testid="export-open-sns-batch-btn"');
    expect(exportHtml).toContain("複数 SNS サイズへ一括書き出し...");

    // SnsBatchExportModal renders all 5 default enabled cards + custom size adder + high-contrast selects
    const modalHtml = renderToStaticMarkup(
      createElement(SnsBatchExportModal, {
        open: true,
        studio,
        onClose: () => {},
      }),
    );
    expect(modalHtml).toContain('data-testid="sns-batch-export-modal"');
    expect(modalHtml).toContain('data-testid="sns-add-custom-toggle"');
    expect(modalHtml).toContain("選択中の 5 サイズを一括書き出し");
    for (const id of [
      "youtube_thumb",
      "instagram_feed",
      "stories_reels",
      "square_post",
      "x_ogp_card",
    ]) {
      expect(modalHtml).toContain(`data-sns-card-id="${id}"`);
      expect(modalHtml).toContain(`data-sns-card-fit-select="${id}"`);
      expect(modalHtml).toContain(`data-sns-card-focal-x="${id}"`);
      expect(modalHtml).toContain(`data-sns-card-focal-y="${id}"`);
    }
    // Ensure <select> elements inherit theme.css high-contrast token border without overriding dark/light bg/text
    expect(modalHtml).toContain("border-[var(--select-border)]");
  });
});
