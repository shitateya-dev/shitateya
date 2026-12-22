import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient, createTauriStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import {
  buildShapeLayerUpdatePatch,
  resetTextLayerTypographyStore,
  resolveShapeEditorStateFromLayer,
} from "../features/inspector/textShapeEditorModel";
import { formatUserFacingOperationError } from "../features/photo/photoErrorDiagnostics";
import {
  buildUpdateShapeLayerCommandInput,
  executeAddShapeLayer,
  executeAddTextLayer,
  executeUpdateShapeLayer,
} from "../features/photo/photoLayerCommands";
import {
  DEFAULT_LAYER_TRANSFORM,
  DEFAULT_SHAPE_SPEC,
  photoProActions,
} from "../features/photo/photoProStore";
import type {
  LayerDto_Serialize,
  ProjectSnapshotDto_Serialize,
  UpdateShapeLayerInput_Deserialize,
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

describe("Issue #73: Photo 図形レイヤーの厳密な幅 (px) / 高さ (px)・位置 X/Y 数値指定と PhotoInspector 実配線", () => {
  it("シナリオ 1: PhotoInspector の図形エディターが純日本語の「幅 (px)」「高さ (px)」数値入力と実寸値を表示し、変更時に widthPx / heightPx / x / y をディスパッチする", async () => {
    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "Shape_Dimensions_73",
      canvas: { width: 1080, height: 1080, fps: 30, backgroundHex: "#111827" },
    });

    const shapeLayer: LayerDto_Serialize = {
      id: "shape_exact_1",
      name: "強調帯",
      kind: "solid_fill",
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
      // 1080x1080 中央 (540, 540) に対し左上 (150, 100)・サイズ 600x200 => 中心 (450, 200) => offset (-90, -340)
      transform: {
        ...DEFAULT_LAYER_TRANSFORM,
        offsetX: -90,
        offsetY: -340,
      },
      effects: [],
      shapeSpec: {
        ...DEFAULT_SHAPE_SPEC,
        kind: "rectangle",
        fillHex: "#ef4444",
        strokeHex: null,
        strokeWidth: 0,
        cornerRadius: 0,
        widthPx: 600,
        heightPx: 200,
      },
    };

    const project: ProjectSnapshotDto_Serialize = {
      ...base,
      layers: [shapeLayer],
    };

    const dispatched: Array<{
      layerId: string;
      patch: Omit<UpdateShapeLayerInput_Deserialize, "projectId" | "layerId">;
    }> = [];
    const studio = buildMockStudioController(project, {
      selectedLayerId: shapeLayer.id,
      updateShapeLayer: async (layerId, patch) => {
        dispatched.push({ layerId, patch });
      },
    });

    // 1. PhotoInspector の「変形/FX」セクションに純日本語の「幅 (px)」「高さ (px)」と実寸 600 / 200・位置 150 / 100 が描画される
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio,
        initialOpenSection: "transform",
      }),
    );
    expect(inspectorHtml).toContain('data-testid="layer-shape-editor-section"');
    expect(inspectorHtml).toContain("幅 (px)");
    expect(inspectorHtml).toContain("高さ (px)");
    expect(inspectorHtml).toContain('aria-label="幅 (px)"');
    expect(inspectorHtml).toContain('aria-label="高さ (px)"');
    expect(inspectorHtml).toContain('data-testid="shape-editor-width"');
    expect(inspectorHtml).toContain('data-testid="shape-editor-height"');
    expect(inspectorHtml).toContain('value="600"');
    expect(inspectorHtml).toContain('value="200"');
    expect(inspectorHtml).toContain('value="150"');
    expect(inspectorHtml).toContain('value="100"');

    // 2. 600x200 -> 300x300・位置 (390, 250) への更新パッチを生成し executeUpdateShapeLayer でディスパッチ
    const patch = buildShapeLayerUpdatePatch(
      shapeLayer,
      {
        kind: "ellipse",
        width: 300,
        height: 300,
        x: 390,
        y: 250,
      },
      project.canvas,
      shapeLayer.transform,
    );
    expect(patch.shapeSpec.widthPx).toBe(300);
    expect(patch.shapeSpec.heightPx).toBe(300);
    expect(patch.transform.scaleX).toBe(1);
    expect(patch.transform.scaleY).toBe(1);
    expect(patch.transform.offsetX).toBe(0);
    expect(patch.transform.offsetY).toBe(-140);

    await executeUpdateShapeLayer(studio, shapeLayer, patch);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].layerId).toBe(shapeLayer.id);
    expect(dispatched[0].patch).toMatchObject({
      kind: "ellipse",
      widthPx: 300,
      heightPx: 300,
      x: 390,
      y: 250,
    });

    // 3. buildUpdateShapeLayerCommandInput と Tauri クライアント配線が一致する
    const cmdInput = buildUpdateShapeLayerCommandInput(
      project.id,
      shapeLayer.id,
      patch.shapeSpec,
      patch.geometry,
    );
    expect(cmdInput).toMatchObject({
      projectId: project.id,
      layerId: shapeLayer.id,
      kind: "ellipse",
      widthPx: 300,
      heightPx: 300,
      x: 390,
      y: 250,
    });

    const mockCommands = {
      updateShapeLayer: vi.fn(async () => project),
    };
    const tauriClient = createTauriStudioClient(mockCommands as never);
    await tauriClient.updateShapeLayer?.(cmdInput);
    expect(mockCommands.updateShapeLayer).toHaveBeenCalledWith(cmdInput);
  });

  it("シナリオ 2: ブラウザクライアントの updateShapeLayer が widthPx / heightPx / x / y を原子的に更新・検証し、Undo/Redo で復元できる", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "Browser_Shape_Dims_73",
      canvas: { width: 1080, height: 1080, fps: 30, backgroundHex: "#0f172a" },
    });

    const withShape = await client.addShapeLayer?.({
      projectId: created.id,
      name: "楕円バッジ",
      spec: {
        kind: "ellipse",
        fillHex: "#22c55e",
        strokeHex: null,
        strokeWidth: 0,
        cornerRadius: 0,
        widthPx: 400,
        heightPx: 240,
      },
    });
    expect(withShape).toBeDefined();
    const layerId = withShape?.layers[0].id ?? "";

    // 400x240 -> 300x300 かつ左上 (390, 250) へ更新
    const updated = await client.updateShapeLayer?.({
      projectId: created.id,
      layerId,
      widthPx: 300,
      heightPx: 300,
      x: 390,
      y: 250,
    });
    expect(updated?.layers[0].shapeSpec?.widthPx).toBe(300);
    expect(updated?.layers[0].shapeSpec?.heightPx).toBe(300);
    // 中心 (390+150=540, 250+150=400) - キャンバス中心 (540, 540) = (0, -140)
    expect(updated?.layers[0].transform?.offsetX).toBe(0);
    expect(updated?.layers[0].transform?.offsetY).toBe(-140);

    // 範囲外（0 や 20000）は拒否される
    await expect(
      client.updateShapeLayer?.({
        projectId: created.id,
        layerId,
        widthPx: 0,
      }),
    ).rejects.toThrow(/width_px/i);
    await expect(
      client.updateShapeLayer?.({
        projectId: created.id,
        layerId,
        heightPx: 20000,
      }),
    ).rejects.toThrow(/height_px/i);

    // Undo で 400x240 へ戻り、Redo で 300x300 へ戻る
    const undone = await client.undoProject(created.id);
    expect(undone.layers[0].shapeSpec?.widthPx).toBe(400);
    expect(undone.layers[0].shapeSpec?.heightPx).toBe(240);
    expect(undone.layers[0].transform?.offsetY).toBe(0);

    const redone = await client.redoProject(created.id);
    expect(redone.layers[0].shapeSpec?.widthPx).toBe(300);
    expect(redone.layers[0].shapeSpec?.heightPx).toBe(300);
    expect(redone.layers[0].transform?.offsetY).toBe(-140);
  });

  it("シナリオ 3: widthPx / heightPx を持つ図形と持たない旧 .sht 図形の両方を正確に解決できる", () => {
    const canvas = { width: 1080, height: 1080 };
    const baseLayer: LayerDto_Serialize = {
      id: "shp_compat",
      name: "区切り線",
      kind: "solid_fill",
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
    };

    // 明示寸法（500x12 の直線）はキャンバス比 36% ではなく 500x12 をそのまま返す
    const exactLine = resolveShapeEditorStateFromLayer(
      {
        ...baseLayer,
        shapeSpec: {
          kind: "line",
          fillHex: null,
          strokeHex: "#facc15",
          strokeWidth: 12,
          cornerRadius: 0,
          widthPx: 500,
          heightPx: 12,
        },
      },
      canvas,
    );
    expect(exactLine.width).toBe(500);
    expect(exactLine.height).toBe(12);
    expect(exactLine.x).toBe(290);
    expect(exactLine.y).toBe(534);

    // 旧 .sht（widthPx / heightPx なし）は既定の 36%（389x389）にフォールバックする
    const legacyShape = resolveShapeEditorStateFromLayer(
      {
        ...baseLayer,
        shapeSpec: {
          kind: "rectangle",
          fillHex: "#ffffff",
          strokeHex: null,
          strokeWidth: 0,
          cornerRadius: 0,
        },
      },
      canvas,
    );
    expect(legacyShape.width).toBe(Math.round(1080 * 0.36));
    expect(legacyShape.height).toBe(Math.round(1080 * 0.36));
  });

  it("シナリオ 4 (Issue #317): ブラウザ実行時でも図形・文字レイヤー追加直後に幅/高さ(px)をエラーゼロで変更でき、万一の操作エラーも日本語化される", async () => {
    const client = createBrowserStudioClient();
    let currentProject = await client.createProject({
      name: "Browser_Shape_Live_Resize_317",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    let selectedLayerId: string | null = null;
    const errors: string[] = [];

    const studio = buildMockStudioController(currentProject, {
      get project() {
        return currentProject;
      },
      get selectedLayerId() {
        return selectedLayerId;
      },
      setSelectedLayerId: (id) => {
        selectedLayerId = id;
      },
      addShapeLayer: async (name, spec, options) => {
        const updated = await client.addShapeLayer?.({
          projectId: currentProject.id,
          name,
          spec,
          ...(options?.x !== undefined ? { x: options.x } : {}),
          ...(options?.y !== undefined ? { y: options.y } : {}),
        });
        if (!updated) return null;
        currentProject = updated;
        const newest = updated.layers[updated.layers.length - 1] ?? null;
        selectedLayerId = newest?.id ?? null;
        return newest;
      },
      addTextLayer: async (name, spec) => {
        const updated = await client.addTextLayer?.({
          projectId: currentProject.id,
          name,
          spec,
        });
        if (!updated) return null;
        currentProject = updated;
        const newest = updated.layers[updated.layers.length - 1] ?? null;
        selectedLayerId = newest?.id ?? null;
        return newest;
      },
      updateShapeLayer: async (layerId, patch) => {
        try {
          const updated = await client.updateShapeLayer?.({
            projectId: currentProject.id,
            layerId,
            ...patch,
          });
          if (updated) currentProject = updated;
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      },
      updateTextLayer: async (layerId, patch) => {
        try {
          const updated = await client.updateTextLayer?.({
            projectId: currentProject.id,
            layerId,
            ...patch,
          });
          if (updated) currentProject = updated;
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      },
    });

    // 1. 「図形」追加直後に実体 shapeSpec (widthPx / heightPx あり) が付与される
    await executeAddShapeLayer(studio, "角丸シェイプ", { ...DEFAULT_SHAPE_SPEC });
    const addedShape = currentProject.layers[currentProject.layers.length - 1];
    expect(addedShape).toBeDefined();
    expect(addedShape.shapeSpec).toBeDefined();
    expect(addedShape.shapeSpec?.widthPx).toBe(Math.round(1920 * 0.36));
    expect(addedShape.shapeSpec?.heightPx).toBe(Math.round(1080 * 0.36));

    // 2. 幅 460px / 高さ 280px へ即時変更しエラー 0 件で確定更新される
    const resizePatch = buildShapeLayerUpdatePatch(
      addedShape,
      { width: 460, height: 280 },
      currentProject.canvas,
      addedShape.transform,
    );
    await executeUpdateShapeLayer(studio, addedShape, resizePatch);
    expect(errors).toEqual([]);
    const resizedShape = currentProject.layers.find((l) => l.id === addedShape.id);
    expect(resizedShape?.shapeSpec?.widthPx).toBe(460);
    expect(resizedShape?.shapeSpec?.heightPx).toBe(280);

    // 3. 文字レイヤーも同様に textSpec 実体付きで追加・編集できエラー 0 件
    await executeAddTextLayer(studio, "見出しテキスト", {
      text: "新着コレクション",
      fontFamily: "Sans",
      fontSize: 56,
      colorHex: "#ffffff",
      align: "center",
      lineHeight: 1.2,
      outlineColorHex: null,
      outlineWidth: 0,
    });
    const addedText = currentProject.layers[currentProject.layers.length - 1];
    expect(addedText.kind).toBe("text");
    expect(addedText.textSpec?.text).toBe("新着コレクション");
    await studio.updateTextLayer?.(addedText.id, { text: "更新後タイトル", fontSize: 72 });
    expect(errors).toEqual([]);
    expect(currentProject.layers.find((l) => l.id === addedText.id)?.textSpec?.text).toBe(
      "更新後タイトル",
    );

    // 4. 万一の英語生エラーも内部IDを露出せず自然な日本語へ変換される
    const localized = formatUserFacingOperationError("Layer 'layer_2' is not a shape layer");
    expect(localized).not.toContain("layer_2");
    expect(localized).not.toMatch(/not a shape layer/i);
    expect(localized).toContain("図形レイヤー");
  });
});
