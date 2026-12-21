import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { LayerTransformEffectsPanel } from "../features/inspector/LayerTransformEffectsPanel";
import {
  applyShapeLayerUpdateToSnapshot,
  applyTextLayerUpdateToSnapshot,
  buildShapeLayerUpdatePatch,
  buildTextLayerUpdatePatch,
  clampShapeCornerRadius,
  clampShapeRectToCanvas,
  computeAspectLockedShapeSize,
  getTextLayerTypography,
  isEditableShapeLayer,
  isEditableTextLayer,
  resetTextLayerTypographyStore,
  resolveShapeEditorStateFromLayer,
  resolveTextEditorStateFromLayer,
  setTextLayerTypography,
  TEXT_FONT_FAMILY_PRESETS,
  validateShapeEditorState,
  validateTextEditorState,
} from "../features/inspector/textShapeEditorModel";
import {
  createDefaultLayerEffect,
  DEFAULT_LAYER_TRANSFORM,
  DEFAULT_SHAPE_SPEC,
  DEFAULT_TEXT_SPEC,
  photoProActions,
} from "../features/photo/photoProStore";
import type { LayerDto_Serialize, ProjectSnapshotDto_Serialize } from "../generated/bindings";

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.9",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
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
  photoProActions.resetPhotoProState();
  resetTextLayerTypographyStore();
});

describe("Photo 文字・図形の直接再編集と数値精密指定 利用者シナリオ (Issue #74・#73)", () => {
  it("シナリオ 1: 既存テキストレイヤーの本文・書体・字間・縦書き・装飾を変更すると再作成せずそのまま更新パッチが生成される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Thumbnail_Text_ReEdit",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withText = await client.addLayer({
      projectId: project.id,
      name: "メイン見出し",
      kind: "text",
      sourcePath: null,
    });

    const existingBlur = createDefaultLayerEffect("blur");
    const existingTransform = {
      ...DEFAULT_LAYER_TRANSFORM,
      offsetX: -140,
      offsetY: -220,
      rotationDeg: -4,
    };
    const textLayer: LayerDto_Serialize = {
      ...withText.layers[0],
      transform: existingTransform,
      effects: [existingBlur],
      textSpec: { ...DEFAULT_TEXT_SPEC },
    };
    const projectWithText: ProjectSnapshotDto_Serialize = {
      ...withText,
      layers: [textLayer],
    };

    expect(isEditableTextLayer(textLayer)).toBe(true);
    expect(isEditableShapeLayer(textLayer)).toBe(false);
    expect(TEXT_FONT_FAMILY_PRESETS.some((preset) => preset.id === "Noto Serif JP")).toBe(true);

    // 既存テキストの誤字修正（複数行）・明朝体変更・字間・行間・縦書き・太字斜体・縁取り・ドロップシャドウを指定
    const patch = buildTextLayerUpdatePatch(
      textLayer,
      {
        text: "春の特別セール\n最大 50% OFF",
        fontFamily: "Noto Serif JP",
        fontSize: 96,
        colorHex: "#FFE066",
        bold: true,
        italic: true,
        align: "left",
        letterSpacingPx: 4.5,
        lineHeight: 1.45,
        vertical: true,
        outlineEnabled: true,
        outlineColorHex: "#1A1B20",
        outlineWidth: 4,
        dropShadow: {
          enabled: true,
          offsetX: 8,
          offsetY: 12,
          blurRadius: 18,
          colorHex: "#000000",
          opacity: 0.72,
        },
      },
      textLayer.effects,
    );

    // 再作成せず同じレイヤー ID と位置・変形・既存ぼかしエフェクトを維持すること
    expect(patch.recreateLayer).toBe(false);
    expect(patch.preserveTransform).toBe(true);
    expect(patch.layerId).toBe(textLayer.id);
    expect(patch.textSpec).toEqual({
      text: "春の特別セール\n最大 50% OFF",
      fontFamily: "Noto Serif JP",
      fontSize: 96,
      colorHex: "#ffe066",
      align: "left",
      lineHeight: 1.45,
      outlineColorHex: "#1a1b20",
      outlineWidth: 4,
    });
    expect(patch.typography).toEqual({
      bold: true,
      italic: true,
      letterSpacingPx: 4.5,
      vertical: true,
    });
    expect(patch.dropShadowEffect?.effect).toEqual({
      type: "drop_shadow",
      offsetX: 8,
      offsetY: 12,
      blurRadius: 18,
      colorHex: "#000000",
      opacity: 0.72,
    });
    expect(patch.nextEffects).toHaveLength(2);
    expect(patch.nextEffects[0]).toEqual(existingBlur);

    // スナップショットへ適用してもレイヤー数は増えず、位置・回転を保ったまま中身だけ更新される
    const updatedProject = applyTextLayerUpdateToSnapshot(projectWithText, patch);
    expect(updatedProject.layers).toHaveLength(1);
    expect(updatedProject.layers[0].id).toBe(textLayer.id);
    expect(updatedProject.layers[0].transform).toEqual(existingTransform);
    expect(updatedProject.layers[0].textSpec?.text).toBe("春の特別セール\n最大 50% OFF");
    expect(updatedProject.layers[0].textSpec?.fontFamily).toBe("Noto Serif JP");

    setTextLayerTypography(textLayer.id, patch.typography);
    expect(getTextLayerTypography(textLayer.id)).toEqual(patch.typography);

    const reResolved = resolveTextEditorStateFromLayer(updatedProject.layers[0]);
    expect(reResolved.text).toBe("春の特別セール\n最大 50% OFF");
    expect(reResolved.letterSpacingPx).toBe(4.5);
    expect(reResolved.vertical).toBe(true);
    expect(reResolved.dropShadow.enabled).toBe(true);

    // 範囲外の値はバリデーションで検知され、パッチ生成時は安全範囲へ正規化される
    const issues = validateTextEditorState({
      text: "   ",
      fontSize: 9999,
      letterSpacingPx: -100,
      lineHeight: 0.1,
      colorHex: "invalid",
    });
    expect(issues.map((issue) => issue.field)).toEqual([
      "text",
      "fontSize",
      "letterSpacingPx",
      "lineHeight",
      "colorHex",
    ]);
  });

  it("シナリオ 2: 図形レイヤーの位置 X/Y・幅 W/高さ H（縦横比ロック含む）・角丸・塗り/縁取りを数値指定で正確に変更できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Banner_Shape_Precision",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withShape = await client.addLayer({
      projectId: project.id,
      name: "強調バッジ",
      kind: "solid_fill",
      sourcePath: null,
    });

    const shapeLayer: LayerDto_Serialize = {
      ...withShape.layers[0],
      transform: {
        ...DEFAULT_LAYER_TRANSFORM,
        rotationDeg: 15,
        flipX: true,
      },
      shapeSpec: { ...DEFAULT_SHAPE_SPEC },
    };
    const projectWithShape: ProjectSnapshotDto_Serialize = {
      ...withShape,
      layers: [shapeLayer],
    };

    expect(isEditableShapeLayer(shapeLayer)).toBe(true);
    expect(isEditableTextLayer(shapeLayer)).toBe(false);

    // 「幅 600、高さ 200、位置 X=120, Y=140、角丸 32px、塗りあり・線あり 6px」を数値指定
    const precisionPatch = buildShapeLayerUpdatePatch(
      shapeLayer,
      {
        kind: "rounded_rect",
        x: 120,
        y: 140,
        width: 600,
        height: 200,
        cornerRadius: 32,
        fillEnabled: true,
        fillHex: "#FF5A36",
        strokeEnabled: true,
        strokeHex: "#FFFFFF",
        strokeWidth: 6,
      },
      project.canvas,
      shapeLayer.transform,
    );

    expect(precisionPatch.recreateLayer).toBe(false);
    expect(precisionPatch.layerId).toBe(shapeLayer.id);
    expect(precisionPatch.geometry).toEqual({ x: 120, y: 140, width: 600, height: 200 });
    expect(precisionPatch.shapeSpec).toEqual({
      kind: "rounded_rect",
      fillHex: "#ff5a36",
      strokeHex: "#ffffff",
      strokeWidth: 6,
      cornerRadius: 32,
      widthPx: 600,
      heightPx: 200,
    });
    // 既存の回転・左右反転はそのまま維持されること
    expect(precisionPatch.transform.rotationDeg).toBe(15);
    expect(precisionPatch.transform.flipX).toBe(true);
    // 中心座標 (120 + 300 = 420, 140 + 100 = 240) のキャンバス中央 (960, 540) からのオフセット一致
    expect(precisionPatch.transform.offsetX).toBe(-540);
    expect(precisionPatch.transform.offsetY).toBe(-300);

    // スナップショット適用後に再復元しても 1px のズレもなく一致すること
    const updatedProject = applyShapeLayerUpdateToSnapshot(projectWithShape, precisionPatch);
    expect(updatedProject.layers).toHaveLength(1);
    const restored = resolveShapeEditorStateFromLayer(updatedProject.layers[0], project.canvas);
    expect(restored.x).toBe(120);
    expect(restored.y).toBe(140);
    expect(restored.width).toBe(600);
    expect(restored.height).toBe(200);
    expect(restored.cornerRadius).toBe(32);
    expect(restored.fillEnabled).toBe(true);
    expect(restored.fillHex).toBe("#ff5a36");
    expect(restored.strokeHex).toBe("#ffffff");
    expect(restored.strokeWidth).toBe(6);

    // 縦横比ロック計算: 600x200 (3:1) の幅を 900 に変えると高さが 300 になり、高さを 150 に変えると幅が 450 になる
    const lockedByWidth = computeAspectLockedShapeSize(600, 200, "width", 900, {
      maxWidth: 1920,
      maxHeight: 1080,
    });
    expect(lockedByWidth).toEqual({ width: 900, height: 300 });

    const lockedByHeight = computeAspectLockedShapeSize(600, 200, "height", 150, {
      maxWidth: 1920,
      maxHeight: 1080,
    });
    expect(lockedByHeight).toEqual({ width: 450, height: 150 });

    // キャンバス安全境界クランプと角丸クランプ
    const clampedRect = clampShapeRectToCanvas(
      { x: 1700, y: -50, width: 600, height: 200 },
      project.canvas,
    );
    expect(clampedRect).toEqual({ x: 1320, y: 0, width: 600, height: 200 });
    expect(clampShapeCornerRadius(250, 200, 80)).toBe(40);

    // 塗りなし矩形・直線（区切り線）への切替
    const outlineOnlyPatch = buildShapeLayerUpdatePatch(
      updatedProject.layers[0],
      {
        kind: "ellipse",
        fillEnabled: false,
        strokeEnabled: true,
        strokeHex: "#00D4FF",
        strokeWidth: 4,
      },
      project.canvas,
    );
    expect(outlineOnlyPatch.shapeSpec.kind).toBe("ellipse");
    expect(outlineOnlyPatch.shapeSpec.fillHex).toBeNull();
    expect(outlineOnlyPatch.shapeSpec.strokeHex).toBe("#00d4ff");

    const dividerPatch = buildShapeLayerUpdatePatch(
      updatedProject.layers[0],
      {
        kind: "line",
        width: 800,
        height: 8,
        fillEnabled: true,
        strokeEnabled: false,
        strokeWidth: 0,
      },
      project.canvas,
    );
    expect(dividerPatch.shapeSpec.kind).toBe("line");
    expect(dividerPatch.shapeSpec.fillHex).toBeNull();
    expect(dividerPatch.shapeSpec.strokeHex).not.toBeNull();
    expect(dividerPatch.shapeSpec.strokeWidth).toBeGreaterThanOrEqual(1);

    const shapeIssues = validateShapeEditorState(
      { width: 2, height: 5000, cornerRadius: -5, strokeWidth: 300 },
      project.canvas,
    );
    expect(shapeIssues.map((issue) => issue.field)).toEqual([
      "width",
      "height",
      "cornerRadius",
      "strokeWidth",
    ]);
  });

  it("シナリオ 3: 拡張後 LayerTransformEffectsPanel でテキスト選択時・図形選択時それぞれ専用編集欄が SSR 描画され、既存操作も維持される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Inspector_SSR_Check",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withText = await client.addLayer({
      projectId: project.id,
      name: "キャンペーン見出し",
      kind: "text",
      sourcePath: null,
    });
    const withShape = await client.addLayer({
      projectId: project.id,
      name: "強調帯",
      kind: "solid_fill",
      sourcePath: null,
    });
    const withImage = await client.addLayer({
      projectId: project.id,
      name: "背景写真",
      kind: "image",
      sourcePath: "/samples/bg.png",
    });

    const textLayer: LayerDto_Serialize = {
      ...withText.layers[0],
      textSpec: {
        ...DEFAULT_TEXT_SPEC,
        text: "限定公開\n今週末まで",
        fontFamily: "Noto Serif JP",
        fontSize: 72,
      },
    };
    const shapeLayer: LayerDto_Serialize = {
      ...withShape.layers[1],
      shapeSpec: {
        ...DEFAULT_SHAPE_SPEC,
        kind: "rounded_rect",
        cornerRadius: 24,
      },
    };
    const imageLayer: LayerDto_Serialize = withImage.layers[2];
    const fullProject: ProjectSnapshotDto_Serialize = {
      ...withImage,
      layers: [textLayer, shapeLayer, imageLayer],
    };
    const studio = buildMockStudioController(fullProject);

    // 1) テキストレイヤー選択時の SSR 描画検証
    const textPanelHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, { studio, layer: textLayer }),
    );
    expect(textPanelHtml).toContain('data-testid="layer-transform-effects-panel"');
    expect(textPanelHtml).toContain('data-testid="layer-text-editor-section"');
    expect(textPanelHtml).not.toContain('data-testid="layer-shape-editor-section"');
    expect(textPanelHtml).toContain('data-testid="text-editor-content"');
    expect(textPanelHtml).toContain("限定公開\n今週末まで");
    expect(textPanelHtml).toContain('data-testid="text-editor-font-family"');
    expect(textPanelHtml).toContain("Noto Sans JP（ゴシック）");
    expect(textPanelHtml).toContain("Noto Serif JP（明朝）");
    expect(textPanelHtml).toContain('data-testid="text-editor-font-size"');
    expect(textPanelHtml).toContain('data-testid="text-editor-color"');
    expect(textPanelHtml).toContain('data-testid="text-editor-bold"');
    expect(textPanelHtml).toContain('data-testid="text-editor-italic"');
    expect(textPanelHtml).toContain('data-testid="text-editor-vertical"');
    expect(textPanelHtml).toContain('data-testid="text-editor-align-left"');
    expect(textPanelHtml).toContain('data-testid="text-editor-align-center"');
    expect(textPanelHtml).toContain('data-testid="text-editor-align-right"');
    expect(textPanelHtml).toContain("字間");
    expect(textPanelHtml).toContain("行間倍率");
    expect(textPanelHtml).toContain("縁取り幅");
    expect(textPanelHtml).toContain('data-testid="text-editor-shadow-toggle"');
    // 既存の自由変形・エフェクト UI も維持されること
    expect(textPanelHtml).toContain("左右反転");
    expect(textPanelHtml).toContain("ガウスぼかし");

    // 2) 図形レイヤー選択時の SSR 描画検証
    const shapePanelHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, { studio, layer: shapeLayer }),
    );
    expect(shapePanelHtml).toContain('data-testid="layer-shape-editor-section"');
    expect(shapePanelHtml).not.toContain('data-testid="layer-text-editor-section"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-kind-rectangle"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-kind-rounded_rect"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-kind-ellipse"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-kind-line"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-x"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-y"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-width"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-height"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-aspect-lock"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-corner-radius"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-fill-toggle"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-fill-color"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-stroke-toggle"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-stroke-color"');
    expect(shapePanelHtml).toContain('data-testid="shape-editor-stroke-width"');
    expect(shapePanelHtml).toContain("1920×1080px");
    expect(shapePanelHtml).toContain("角丸マスク");

    // 3) 通常画像レイヤー選択時は専用セクションを出さず既存 UI のみを描画する
    const imagePanelHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, { studio, layer: imageLayer }),
    );
    expect(imagePanelHtml).not.toContain('data-testid="layer-text-editor-section"');
    expect(imagePanelHtml).not.toContain('data-testid="layer-shape-editor-section"');
    expect(imagePanelHtml).toContain("位置・拡大縮小・回転");
    expect(imagePanelHtml).toContain("レイヤーエフェクト");

    // 4) ロック中テキストレイヤーは編集コントロールも disabled で保護される
    const lockedTextHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, {
        studio,
        layer: { ...textLayer, locked: true },
      }),
    );
    expect(lockedTextHtml).toContain("ロック中");
    expect(lockedTextHtml).toContain('data-testid="text-editor-content"');
    expect(lockedTextHtml).toContain("disabled");
  });
});
