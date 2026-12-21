import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient, createTauriStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { LayerTransformEffectsPanel } from "../features/inspector/LayerTransformEffectsPanel";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import {
  buildShapeLayerUpdatePatch,
  buildTextLayerUpdatePatch,
  resetTextLayerTypographyStore,
} from "../features/inspector/textShapeEditorModel";
import {
  executeUpdateShapeLayer,
  executeUpdateTextLayer,
} from "../features/photo/photoLayerCommands";
import {
  DEFAULT_LAYER_TRANSFORM,
  DEFAULT_SHAPE_SPEC,
  DEFAULT_TEXT_SPEC,
  photoProActions,
} from "../features/photo/photoProStore";
import type {
  LayerDto_Serialize,
  ProjectSnapshotDto_Serialize,
  UpdateShapeLayerInput_Deserialize,
  UpdateTextLayerInput_Deserialize,
} from "../generated/bindings";

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    workspace: "photo",
    density: "desktop",
    project,
    timeline: null,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    activeTool: "select",
    setActiveTool: noop,
    histogram: null,
    loadedImages: new Map(),
    updateLayer: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    applyCrop: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    ...overrides,
  } as unknown as StudioStateController;
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  resetTextLayerTypographyStore();
});

describe("Issue #74: Photo テキスト・図形レイヤーのその場非破壊編集・Undo/Redo・PhotoInspector 実配線シナリオ", () => {
  it("シナリオ 1: studioClient の updateTextLayer / updateShapeLayer が変形・不透明度・ブレンドモード・効果を保ったまま更新し、Undo/Redo で完全復元できる", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "Inplace_Edit_74",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#111827" },
    });

    const withText = await client.addLayer({
      projectId: created.id,
      name: "メイン見出し",
      kind: "text",
      sourcePath: null,
      textSpec: {
        ...DEFAULT_TEXT_SPEC,
        text: "編集前の見出し",
        fontFamily: "Noto Sans JP",
        fontSize: 64,
        colorHex: "#ef4444",
        align: "center",
        lineHeight: 1.2,
        outlineColorHex: "#000000",
        outlineWidth: 2,
      },
    });
    const textLayerId = withText.layers[0].id;
    await client.updateLayer({
      projectId: created.id,
      layerId: textLayerId,
      name: null,
      visible: null,
      opacity: 0.85,
      blendMode: "screen",
      adjustment: null,
      locked: null,
    });

    const updatedText = await client.updateTextLayer?.({
      projectId: created.id,
      layerId: textLayerId,
      text: "編集後の見出し",
      fontFamily: "Noto Serif JP",
      fontSize: 92,
      colorHex: "#22c55e",
      align: "right",
      lineHeight: 1.5,
      outlineColorHex: "#1e293b",
      outlineWidth: 4,
    });
    expect(updatedText).toBeDefined();
    expect(updatedText?.layers).toHaveLength(1);
    expect(updatedText?.layers[0].id).toBe(textLayerId);
    expect(updatedText?.layers[0].opacity).toBe(0.85);
    expect(updatedText?.layers[0].blendMode).toBe("screen");
    expect(updatedText?.layers[0].textSpec).toEqual({
      text: "編集後の見出し",
      fontFamily: "Noto Serif JP",
      fontSize: 92,
      colorHex: "#22c55e",
      align: "right",
      lineHeight: 1.5,
      outlineColorHex: "#1e293b",
      outlineWidth: 4,
    });

    // 空白テキストは拒否される
    await expect(
      client.updateTextLayer?.({
        projectId: created.id,
        layerId: textLayerId,
        text: "   ",
      }),
    ).rejects.toThrow(/empty/i);

    // Undo で編集前へ復元・Redo で編集後へ再適用
    const undone = await client.undoProject(created.id);
    expect(undone.layers[0].textSpec?.text).toBe("編集前の見出し");
    expect(undone.layers[0].textSpec?.colorHex).toBe("#ef4444");
    expect(undone.layers[0].opacity).toBe(0.85);

    const redone = await client.redoProject(created.id);
    expect(redone.layers[0].textSpec?.text).toBe("編集後の見出し");
    expect(redone.layers[0].textSpec?.colorHex).toBe("#22c55e");

    // テキストレイヤーへの updateShapeLayer は拒否される
    await expect(
      client.updateShapeLayer?.({
        projectId: created.id,
        layerId: textLayerId,
        fillHex: "#3b82f6",
      }),
    ).rejects.toThrow(/not a shape layer/i);
  });

  it("シナリオ 2: executeUpdateTextLayer / executeUpdateShapeLayer が実際の updateTextLayer / updateShapeLayer コマンドへ変換・ディスパッチし、Tauri クライアント配線も一致する", async () => {
    const dispatchedText: Array<{
      layerId: string;
      patch: Omit<UpdateTextLayerInput_Deserialize, "projectId" | "layerId">;
    }> = [];
    const dispatchedShape: Array<{
      layerId: string;
      patch: Omit<UpdateShapeLayerInput_Deserialize, "projectId" | "layerId">;
    }> = [];

    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "Dispatch_Check_74",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const textLayer: LayerDto_Serialize = {
      id: "layer_text_1",
      name: "タイトル",
      kind: "text",
      visible: true,
      opacity: 0.9,
      blendMode: "normal",
      sourcePath: null,
      adjustment: {
        exposure: 0,
        contrast: 0,
        highlights: 0,
        shadows: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        sharpness: 0,
        vignette: 0,
      },
      locked: false,
      transform: { ...DEFAULT_LAYER_TRANSFORM, offsetX: 120, offsetY: 80, rotationDeg: 10 },
      effects: [
        {
          id: "fx_shadow_1",
          enabled: true,
          effect: {
            type: "drop_shadow",
            offsetX: 6,
            offsetY: 8,
            blurRadius: 12,
            colorHex: "#000000",
            opacity: 0.6,
          },
        },
      ],
      textSpec: { ...DEFAULT_TEXT_SPEC, text: "旧タイトル" },
    };
    const shapeLayer: LayerDto_Serialize = {
      ...textLayer,
      id: "layer_shape_1",
      name: "強調枠",
      kind: "solid_fill",
      textSpec: undefined,
      shapeSpec: {
        ...DEFAULT_SHAPE_SPEC,
        kind: "rectangle",
        fillHex: "#ef4444",
        strokeHex: "#ffffff",
        strokeWidth: 4,
        cornerRadius: 0,
      },
    };
    const snapshot: ProjectSnapshotDto_Serialize = {
      ...base,
      layers: [textLayer, shapeLayer],
    };

    const studio = buildMockStudioController(snapshot, {
      updateTextLayer: async (layerId, patch) => {
        dispatchedText.push({ layerId, patch });
      },
      updateShapeLayer: async (layerId, patch) => {
        dispatchedShape.push({ layerId, patch });
      },
    });

    // 1. テキスト編集パッチを実コマンドへディスパッチ
    const textPatch = buildTextLayerUpdatePatch(textLayer, {
      text: "新タイトル",
      fontFamily: "Noto Serif JP",
      fontSize: 84,
      colorHex: "#22c55e",
      align: "right",
      lineHeight: 1.4,
      outlineEnabled: false,
      outlineWidth: 0,
    });
    await executeUpdateTextLayer(studio, textLayer, textPatch);
    expect(dispatchedText).toHaveLength(1);
    expect(dispatchedText[0].layerId).toBe("layer_text_1");
    expect(dispatchedText[0].patch).toMatchObject({
      text: "新タイトル",
      fontFamily: "Noto Serif JP",
      fontSize: 84,
      colorHex: "#22c55e",
      align: "right",
      lineHeight: 1.4,
      clearOutlineColor: true,
      outlineWidth: 0,
    });

    // 2. 図形編集パッチを実コマンドへディスパッチ
    const shapePatch = buildShapeLayerUpdatePatch(
      shapeLayer,
      {
        kind: "rounded_rect",
        fillEnabled: true,
        fillHex: "#22c55e",
        strokeEnabled: true,
        strokeHex: "#e6e8ec",
        strokeWidth: 6,
        cornerRadius: 24,
      },
      snapshot.canvas,
      shapeLayer.transform,
    );
    await executeUpdateShapeLayer(studio, shapeLayer, shapePatch);
    expect(dispatchedShape).toHaveLength(1);
    expect(dispatchedShape[0].layerId).toBe("layer_shape_1");
    expect(dispatchedShape[0].patch).toMatchObject({
      kind: "rounded_rect",
      fillHex: "#22c55e",
      clearFill: false,
      strokeHex: "#e6e8ec",
      clearStroke: false,
      strokeWidth: 6,
      cornerRadius: 24,
    });

    // 3. Tauri クライアントが bindings の updateTextLayer / updateShapeLayer へ直結していること
    const mockTauriCommands = {
      updateTextLayer: vi.fn(async () => snapshot),
      updateShapeLayer: vi.fn(async () => snapshot),
    };
    const tauriClient = createTauriStudioClient(mockTauriCommands as never);
    await tauriClient.updateTextLayer?.({
      projectId: snapshot.id,
      layerId: textLayer.id,
      text: "Tauri 経由更新",
    });
    await tauriClient.updateShapeLayer?.({
      projectId: snapshot.id,
      layerId: shapeLayer.id,
      kind: "ellipse",
      fillHex: "#22c55e",
    });
    expect(mockTauriCommands.updateTextLayer).toHaveBeenCalledTimes(1);
    expect(mockTauriCommands.updateShapeLayer).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 3: PhotoInspector でテキスト・図形レイヤー選択時に純日本語ラベルの編集 UI・書体警告・PR #269 ヘッダー構造が正しく描画される", async () => {
    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "Inspector_UI_74",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#111827" },
    });
    const textLayer: LayerDto_Serialize = {
      id: "txt_1",
      name: "見出し",
      kind: "text",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: null,
      adjustment: {
        exposure: 0,
        contrast: 0,
        highlights: 0,
        shadows: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        sharpness: 0,
        vignette: 0,
      },
      locked: false,
      transform: { ...DEFAULT_LAYER_TRANSFORM },
      effects: [],
      textSpec: {
        ...DEFAULT_TEXT_SPEC,
        text: "限定公開タイトル",
        fontFamily: "MissingTestFont",
      },
    };
    const shapeLayer: LayerDto_Serialize = {
      ...textLayer,
      id: "shp_1",
      name: "強調バッジ",
      kind: "solid_fill",
      textSpec: undefined,
      shapeSpec: {
        ...DEFAULT_SHAPE_SPEC,
        kind: "rounded_rect",
        fillHex: "#22c55e",
        cornerRadius: 24,
      },
    };

    const textStudio = buildMockStudioController(
      { ...base, layers: [textLayer] },
      { selectedLayerId: textLayer.id },
    );

    // 1. デフォルト（色調タブ表示）でもテキスト編集ショートカットと書体警告バナーが出る
    const collapsedTextHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: textStudio,
        fontDiagnosticOverride: {
          requestedFamily: "MissingTestFont",
          resolvedFamily: "Hiragino Sans",
          fellBack: true,
          missingGlyphs: [],
          warnings: [
            "指定書体「MissingTestFont」が見つからないため「Hiragino Sans」で代替描画します。",
          ],
        },
      }),
    );
    expect(collapsedTextHtml).toContain('data-testid="photo-inspector-header"');
    expect(collapsedTextHtml).toContain('data-testid="photo-inspector-scroll-area"');
    expect(collapsedTextHtml).toContain('data-testid="photo-inspector-layer-content-shortcut"');
    expect(collapsedTextHtml).toContain("テキストを編集");
    expect(collapsedTextHtml).toContain("MissingTestFont");

    // 2. 変形/FX セクション展開時は純日本語のテキスト編集 UI（左 / 中央 / 右・縁取り・行間・書体警告）が出る
    const expandedTextHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: textStudio,
        initialOpenSection: "transform",
        fontDiagnosticOverride: {
          requestedFamily: "MissingTestFont",
          resolvedFamily: "Hiragino Sans",
          fellBack: true,
          missingGlyphs: [],
          warnings: [
            "指定書体「MissingTestFont」が見つからないため「Hiragino Sans」で代替描画します。",
          ],
        },
      }),
    );
    expect(expandedTextHtml).toContain('data-testid="layer-text-editor-section"');
    expect(expandedTextHtml).toContain("左");
    expect(expandedTextHtml).toContain("中央");
    expect(expandedTextHtml).toContain("右");
    expect(expandedTextHtml).toContain("行間倍率");
    expect(expandedTextHtml).toContain("MissingTestFont");

    // 3. 図形レイヤー選択時は純日本語の図形種別（四角 / 角丸四角 / 楕円 / 直線）・塗り・線・角丸が出る
    const shapeStudio = buildMockStudioController(
      { ...base, layers: [shapeLayer] },
      { selectedLayerId: shapeLayer.id },
    );
    const shapeHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, {
        studio: shapeStudio,
        layer: shapeLayer,
      }),
    );
    expect(shapeHtml).toContain('data-testid="layer-shape-editor-section"');
    expect(shapeHtml).toContain("四角");
    expect(shapeHtml).toContain("角丸四角");
    expect(shapeHtml).toContain("楕円");
    expect(shapeHtml).toContain("直線");
    expect(shapeHtml).toContain("角丸半径");
    expect(shapeHtml).toContain("#22C55E");
  });
});
