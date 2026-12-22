import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector, type PhotoInspectorSectionId } from "../features/inspector/PhotoInspector";
import { photoProActions } from "../features/photo/photoProStore";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import {
  buildProjectionMatrix,
  buildViewMatrix,
  computeFitCameraForObjects,
  computeMeshBounds,
  createExtrudedText3DMesh,
  type Mesh3D,
  mat4FromTransform,
  mat4Multiply,
  mat4ProjectPoint,
  mat4TransformPoint,
} from "../features/scene3d/scene3dMath";
import {
  evaluateScene3DAtTime,
  getScene3DState,
  scene3dActions,
} from "../features/scene3d/scene3dStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function meshGeometryFingerprint(mesh: Mesh3D): string {
  const sample = mesh.vertices
    .slice(0, 48)
    .map((v) => `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`)
    .join("|");
  return `v:${mesh.vertices.length};t:${mesh.triangles.length};s:${sample}`;
}

function assertToggleExpandedState(html: string, testId: string, expected: boolean): void {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`data-testid="${escaped}"[^>]*aria-expanded="${String(expected)}"`);
  expect(html).toMatch(pattern);
}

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
      version: "0.0.8",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
    density: "laptop",
    viewportWidth: 1366,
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

describe("Issue #125 利用者シナリオ: 日本語 3D 立体文字・初期カメラフレーミング・Photo インスペクタ埋没解消", () => {
  beforeEach(() => {
    scene3dActions.reset();
  });

  afterEach(() => {
    photoProActions.resetPhotoProState();
  });

  it("シナリオ 1: 日本語タイトル「仕立て屋」と「東京」および任意漢字で、文字化けしない互いに異なる 3D 押し出しジオメトリが生成される", () => {
    const shitateyaMesh = createExtrudedText3DMesh({
      text: "仕立て屋",
      depth: 0.36,
      height: 0.95,
      letterSpacing: 0.16,
    });
    const tokyoMesh = createExtrudedText3DMesh({
      text: "東京",
      depth: 0.36,
      height: 0.95,
      letterSpacing: 0.16,
    });

    expect(shitateyaMesh.triangles.length).toBeGreaterThan(60);
    expect(tokyoMesh.triangles.length).toBeGreaterThan(36);
    expect(meshGeometryFingerprint(shitateyaMesh)).not.toBe(meshGeometryFingerprint(tokyoMesh));

    // Z 押し出し厚みは設定どおり正確に保持される
    expect(computeMeshBounds(shitateyaMesh).size.z).toBeCloseTo(0.36, 2);
    expect(computeMeshBounds(tokyoMesh).size.z).toBeCloseTo(0.36, 2);

    // 辞書登録済みの文字だけでなく、辞書外の漢字・仮名でも各文字が一意な 3D ジオメトリになる
    const individualChars = [
      "仕",
      "立",
      "て",
      "屋",
      "東",
      "京",
      "大",
      "阪",
      "桜",
      "海",
      "あ",
      "い",
    ];
    const fingerprints = new Set(
      individualChars.map((ch) =>
        meshGeometryFingerprint(
          createExtrudedText3DMesh({ text: ch, depth: 0.3, height: 0.9, letterSpacing: 0.15 }),
        ),
      ),
    );
    expect(fingerprints.size).toBe(individualChars.length);

    // ブラウザ環境のオフスクリーン Canvas 2D ラスタライズ経路でもグリフ形状ごとに異なるメッシュを生成できる
    const originalOffscreenCanvas = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
    class FakeOffscreenCanvas {
      width: number;
      height: number;
      private lastText = "";

      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }

      getContext(type: string) {
        if (type !== "2d") return null;
        return {
          fillStyle: "#ffffff",
          textAlign: "center",
          textBaseline: "middle",
          font: "",
          clearRect: () => {},
          fillText: (text: string) => {
            this.lastText = text;
          },
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4);
            const code = this.lastText.codePointAt(0) ?? 0;
            for (let py = 8; py < h - 8; py += 1) {
              for (let px = 8; px < w - 8; px += 1) {
                const isHorizontalBar = py >= 16 && py <= 24;
                const isVerticalStem = code % 2 === 0 ? px >= 26 && px <= 36 : px >= 14 && px <= 22;
                const isDiagonal = code % 2 === 1 && Math.abs(px - py) <= 4;
                if (isHorizontalBar || isVerticalStem || isDiagonal) {
                  const idx = (py * w + px) * 4;
                  data[idx] = 255;
                  data[idx + 1] = 255;
                  data[idx + 2] = 255;
                  data[idx + 3] = 255;
                }
              }
            }
            return { data, width: w, height: h };
          },
        };
      }
    }

    try {
      (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = FakeOffscreenCanvas;
      const canvasMeshA = createExtrudedText3DMesh({
        text: "漢",
        depth: 0.34,
        height: 0.95,
        letterSpacing: 0.16,
      });
      const canvasMeshB = createExtrudedText3DMesh({
        text: "字",
        depth: 0.34,
        height: 0.95,
        letterSpacing: 0.16,
      });
      expect(canvasMeshA.triangles.length).toBeGreaterThan(12);
      expect(canvasMeshB.triangles.length).toBeGreaterThan(12);
      expect(meshGeometryFingerprint(canvasMeshA)).not.toBe(meshGeometryFingerprint(canvasMeshB));
    } finally {
      (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = originalOffscreenCanvas;
    }
  });

  it("シナリオ 2: SHITATEYA 初期フレーミングで全頂点がビューポート [-1, 1] 内に収まり右端見切れゼロ、日本語プリセット＆全体収め導線も機能する", () => {
    const initialFrame = evaluateScene3DAtTime(getScene3DState());
    const titleObj = initialFrame.renderObjects.find((obj) => obj.name.includes("SHITATEYA"));
    expect(titleObj).toBeDefined();
    if (!titleObj) return;

    const modelMatrix = mat4FromTransform(titleObj.transform);
    const viewMatrix = buildViewMatrix(initialFrame.camera);

    // ノートPC（4:3 相当の狭い中央ビューポート〜16:9 ワイド）のいずれでも全頂点が [-1, 1] 内に収まる
    for (const aspect of [4 / 3, 720 / 440, 16 / 9]) {
      const projMatrix = buildProjectionMatrix(initialFrame.camera, aspect);
      const viewProj = mat4Multiply(projMatrix, viewMatrix);

      let maxAbsNdcX = 0;
      let maxAbsNdcY = 0;
      for (const localV of titleObj.mesh.vertices) {
        const worldV = mat4TransformPoint(modelMatrix, localV);
        const projected = mat4ProjectPoint(viewProj, worldV);
        expect(projected.visible).toBe(true);
        expect(projected.ndcX).toBeGreaterThanOrEqual(-1);
        expect(projected.ndcX).toBeLessThanOrEqual(1);
        expect(projected.ndcY).toBeGreaterThanOrEqual(-1);
        expect(projected.ndcY).toBeLessThanOrEqual(1);
        maxAbsNdcX = Math.max(maxAbsNdcX, Math.abs(projected.ndcX));
        maxAbsNdcY = Math.max(maxAbsNdcY, Math.abs(projected.ndcY));
      }
      expect(maxAbsNdcX).toBeLessThan(0.95);
      expect(maxAbsNdcY).toBeLessThan(0.95);
    }

    // 長文の日本語タイトルへ書き換えても、全体収め（Fit Camera）計算で全頂点が [-1, 1] 内に収まる
    scene3dActions.updateText3D(titleObj.id, { text: "仕立て屋スタジオ新作公開", height: 1.6 });
    const updatedFrame = evaluateScene3DAtTime(getScene3DState());
    const fittedCamera = computeFitCameraForObjects(
      updatedFrame.renderObjects,
      updatedFrame.camera,
      4 / 3,
    );
    const fitViewProj = mat4Multiply(
      buildProjectionMatrix(fittedCamera, 4 / 3),
      buildViewMatrix(fittedCamera),
    );
    const updatedTitle = updatedFrame.renderObjects.find((obj) => obj.id === titleObj.id);
    expect(updatedTitle).toBeDefined();
    if (!updatedTitle) return;
    const updatedModel = mat4FromTransform(updatedTitle.transform);
    for (const v of updatedTitle.mesh.vertices) {
      const p = mat4ProjectPoint(fitViewProj, mat4TransformPoint(updatedModel, v));
      expect(p.visible).toBe(true);
      expect(p.ndcX).toBeGreaterThanOrEqual(-1);
      expect(p.ndcX).toBeLessThanOrEqual(1);
      expect(p.ndcY).toBeGreaterThanOrEqual(-1);
      expect(p.ndcY).toBeLessThanOrEqual(1);
    }

    // Scene3DStudioPanel 実画面に日本語プリセット追加・切替と全体収め（Fit Camera）導線が揃う
    const html = renderToStaticMarkup(createElement(Scene3DStudioPanel));
    expect(html).toContain('data-scene3d-add="text3d-jp"');
    expect(html).toContain("日本語: 仕立て屋");
    expect(html).toContain('data-scene3d-fit-camera="true"');
    expect(html).toContain("全体収め");
    expect(html).toContain('data-scene3d-text-preset="仕立て屋"');
    expect(html).toContain('data-scene3d-text-preset="東京"');
  });

  it("シナリオ 3: PhotoInspector の初期展開が基本色調のみに整理されてスクロール埋没を防ぎ、切替ピルと各セクションから全機能へアクセスできる", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_Inspector_Compact_UX",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "メイン写真",
      kind: "image",
      sourcePath: "/samples/hero.jpg",
    });
    const studio = buildMockStudioController(project);

    // 初期表示：上部切替ピルバーがあり、基本色調（色調補正マスター）のみ展開され、他の 6 大型セクションは折りたたみ状態
    const initialHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    expect(initialHtml).toContain('data-testid="photo-inspector-section-pills"');
    expect(initialHtml).toContain('data-testid="photo-inspector-expand-all-toggle"');

    const allSectionIds: readonly PhotoInspectorSectionId[] = [
      "grade",
      "transform",
      "curve",
      "wheels",
      "levelsHsl",
      "scopes",
      "cropStraighten",
    ];
    for (const id of allSectionIds) {
      expect(initialHtml).toContain(`data-inspector-pill="${id}"`);
    }

    assertToggleExpandedState(initialHtml, "photo-grade-toggle", true);
    assertToggleExpandedState(initialHtml, "photo-transform-toggle", false);
    assertToggleExpandedState(initialHtml, "photo-curve-toggle", false);
    assertToggleExpandedState(initialHtml, "photo-wheels-toggle", false);
    assertToggleExpandedState(initialHtml, "photo-levels-hsl-toggle", false);
    assertToggleExpandedState(initialHtml, "photo-scopes-toggle", false);
    assertToggleExpandedState(initialHtml, "photo-crop-straighten-toggle", false);

    // 各セクションへワンクリックで切り替えた状態を検証（指定セクションのみ展開し、他は折りたたみ）
    const sectionToggleMap: Record<PhotoInspectorSectionId, string> = {
      grade: "photo-grade-toggle",
      transform: "photo-transform-toggle",
      curve: "photo-curve-toggle",
      wheels: "photo-wheels-toggle",
      levelsHsl: "photo-levels-hsl-toggle",
      scopes: "photo-scopes-toggle",
      cropStraighten: "photo-crop-straighten-toggle",
    };

    for (const targetSection of allSectionIds) {
      const switchedHtml = renderToStaticMarkup(
        createElement(PhotoInspector, { studio, initialOpenSection: targetSection }),
      );
      for (const id of allSectionIds) {
        assertToggleExpandedState(switchedHtml, sectionToggleMap[id], id === targetSection);
      }
    }

    // 「全展開」指定時は主要 6 セクションを一括展開できる
    const allOpenHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "all" }),
    );
    assertToggleExpandedState(allOpenHtml, "photo-grade-toggle", true);
    assertToggleExpandedState(allOpenHtml, "photo-transform-toggle", true);
    assertToggleExpandedState(allOpenHtml, "photo-curve-toggle", true);
    assertToggleExpandedState(allOpenHtml, "photo-wheels-toggle", true);
    assertToggleExpandedState(allOpenHtml, "photo-levels-hsl-toggle", true);
    assertToggleExpandedState(allOpenHtml, "photo-scopes-toggle", true);
    expect(allOpenHtml).toContain("標準表示");
  });

  it("シナリオ 4 (Issue #472): 3D スタジオ右インスペクタが役割別 4 タブ（オブジェクト/カメラ/照明/検品）へ分離され、検品欄や背景欄が他タブの中身を押し出さない", () => {
    const objectHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, { initialInspectorTab: "object" }),
    );
    const cameraHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, { initialInspectorTab: "camera" }),
    );
    const lightingHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, { initialInspectorTab: "lighting" }),
    );
    const inspectHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, { initialInspectorTab: "inspect" }),
    );

    // 1. 4 タブすべてが 1 行タブリストとして描画される
    expect(objectHtml).toContain('data-testid="scene3d-inspector-tabs"');
    expect(objectHtml).toContain('data-testid="scene3d-inspector-tab-object"');
    expect(objectHtml).toContain('data-testid="scene3d-inspector-tab-camera"');
    expect(objectHtml).toContain('data-testid="scene3d-inspector-tab-lighting"');
    expect(objectHtml).toContain('data-testid="scene3d-inspector-tab-inspect"');

    // 2. オブジェクトタブ：検品欄や環境背景欄が上部を占拠せず、オブジェクト設定と立体厚みが直接表示される
    expect(objectHtml).toContain('data-active-tab="object"');
    expect(objectHtml).toContain("3D 空間変形");
    expect(objectHtml).toContain('data-testid="scene3d-material-preset-pills"');
    expect(objectHtml).toContain('data-testid="scene3d-text-extrusion-controls"');
    expect(objectHtml).not.toContain('data-testid="scene3d-lookdev-panel"');
    expect(objectHtml).not.toContain('data-testid="scene3d-environment-details"');

    // 3. カメラタブ：最上部からカメラ制御・被写界深度・マルチカメラカット割りが並び、検品欄や背景欄が混入しない
    expect(cameraHtml).toContain('data-active-tab="camera"');
    expect(cameraHtml).toContain('data-testid="scene3d-camera-controls-card"');
    expect(cameraHtml).toContain('data-testid="scene3d-dof-card"');
    expect(cameraHtml).toContain('data-testid="scene3d-camcut-card"');
    expect(cameraHtml).not.toContain('data-testid="scene3d-lookdev-panel"');
    expect(cameraHtml).not.toContain('data-testid="scene3d-environment-details"');
    expect(cameraHtml.indexOf('data-testid="scene3d-camera-controls-card"')).toBeLessThan(
      cameraHtml.indexOf('data-testid="scene3d-dof-card"'),
    );
    expect(cameraHtml.indexOf('data-testid="scene3d-dof-card"')).toBeLessThan(
      cameraHtml.indexOf('data-testid="scene3d-camcut-card"'),
    );

    // 4. 照明タブ：検品欄が混入せず、主要3カード（照明プリセット・HDRI映り込み・接地影）が環境背景折りたたみより必ず先頭に配置される
    expect(lightingHtml).toContain('data-active-tab="lighting"');
    expect(lightingHtml).toContain('data-testid="scene3d-lighting-preset-card"');
    expect(lightingHtml).toContain('data-testid="scene3d-studio-env-card"');
    expect(lightingHtml).toContain('data-testid="scene3d-lighting-ground-shadow-card"');
    expect(lightingHtml).toContain('data-testid="scene3d-environment-details"');
    expect(lightingHtml).not.toContain('data-testid="scene3d-lookdev-panel"');
    const presetIdx = lightingHtml.indexOf('data-testid="scene3d-lighting-preset-card"');
    const envHdriIdx = lightingHtml.indexOf('data-testid="scene3d-studio-env-card"');
    const shadowIdx = lightingHtml.indexOf('data-testid="scene3d-lighting-ground-shadow-card"');
    const backdropIdx = lightingHtml.indexOf('data-testid="scene3d-environment-details"');
    expect(presetIdx).toBeLessThan(envHdriIdx);
    expect(envHdriIdx).toBeLessThan(shadowIdx);
    expect(shadowIdx).toBeLessThan(backdropIdx);

    // 5. 検品タブ：ルックデブ検品・シェーディング4種・メッシュ診断・4面図書き出し・共有ライブラリー登録が独立表示される
    expect(inspectHtml).toContain('data-active-tab="inspect"');
    expect(inspectHtml).toContain('data-testid="scene3d-lookdev-panel"');
    expect(inspectHtml).toContain('data-testid="scene3d-mesh-diagnostics"');
    expect(inspectHtml).toContain('data-testid="scene3d-export-4view-btn"');
    expect(inspectHtml).toContain('data-testid="scene3d-save-to-library-btn"');
    expect(inspectHtml).not.toContain('data-testid="scene3d-camera-controls-card"');
    expect(inspectHtml).not.toContain('data-testid="scene3d-studio-env-card"');
  });
});
