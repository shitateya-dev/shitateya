import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { LayerTransformEffectsPanel } from "../features/inspector/LayerTransformEffectsPanel";
import {
  buildShapeLayerUpdatePatch,
  buildTextLayerUpdatePatch,
  resolveShapeEditorStateFromLayer,
  resolveTextEditorStateFromLayer,
  type ShapeLayerUpdatePatch,
  type TextLayerUpdatePatch,
} from "../features/inspector/textShapeEditorModel";
import {
  ColorSwatchesPanel,
  resolveNextSwatchApplyTarget,
} from "../features/photo/ColorSwatchesPanel";
import {
  BUILTIN_COLOR_PALETTES,
  evaluateContrastReadability,
  extractDominantPaletteFromRgba,
  generateColorHarmonies,
  hexToRgb,
  suggestReadableForeground,
} from "../features/photo/colorSwatchesEngine";
import {
  colorSwatchesActions,
  getColorSwatchesState,
  PHOTO_COLOR_SWATCHES_STORAGE_KEY,
} from "../features/photo/colorSwatchesStore";
import {
  getGradientPatternState,
  gradientPatternActions,
  resolveLayerGradientPattern,
} from "../features/photo/gradientPatternStore";
import {
  executeUpdateShapeLayer,
  executeUpdateTextLayer,
} from "../features/photo/photoLayerCommands";
import { photoProActions } from "../features/photo/photoProStore";
import type { LayerDto_Serialize, ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
    viewportWidth: 1920,
    project,
    timeline: null,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    activeTool: "select",
    setActiveTool: noop,
    loadedImages: new Map(),
    histogram: null,
    setHistogram: noop,
    addLayerOfKind: asyncNoop,
    updateLayer: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    ...overrides,
  } as unknown as StudioStateController;
}

function createMemoryStorage(): Storage {
  const backing = new Map<string, string>();
  return {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, value);
    },
  };
}

function buildSyntheticMultiColorRgba(
  width: number,
  height: number,
  bands: readonly { hex: string; weight: number }[],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const totalWeight = bands.reduce((acc, band) => acc + band.weight, 0);

  for (let y = 0; y < height; y += 1) {
    // 上下 10% に完全透過（alpha=0）の明るいマゼンタ帯を配置し、抽出から確実に除外されることを検証
    const isTransparentBorder = y < Math.floor(height * 0.1) || y >= Math.ceil(height * 0.9);
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (isTransparentBorder) {
        data[idx] = 255;
        data[idx + 1] = 0;
        data[idx + 2] = 255;
        data[idx + 3] = 0;
        continue;
      }

      const normX = x / width;
      let cursor = 0;
      let chosenHex = bands[bands.length - 1].hex;
      for (const band of bands) {
        cursor += band.weight / totalWeight;
        if (normX <= cursor) {
          chosenHex = band.hex;
          break;
        }
      }
      const rgb = hexToRgb(chosenHex);
      data[idx] = rgb.r;
      data[idx + 1] = rgb.g;
      data[idx + 2] = rgb.b;
      data[idx + 3] = 255;
    }
  }

  return data;
}

function colorDistance(hexA: string, hexB: string): number {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  colorSwatchesActions.resetStore({ clearStorage: true });
  gradientPatternActions.resetStore({ clearStorage: true });
  photoProActions.resetPhotoProState();
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("Issue #328: Photoshop 級スウォッチパレット・代表色自動抽出・調和色・WCAG 視認性判定シナリオ", () => {
  it("シナリオ 1: 多色構成の写真 RGBA から透過ピクセルを除外して 5〜6 色の代表カラーパレットを決定論的に抽出できる", () => {
    const expectedBands = [
      { hex: "#1D3557", weight: 32 }, // 濃紺
      { hex: "#FFD600", weight: 24 }, // 高視認イエロー
      { hex: "#E63946", weight: 18 }, // 強調レッド
      { hex: "#2A9D8F", weight: 14 }, // ミントグリーン
      { hex: "#F8F9FA", weight: 12 }, // オフホワイト
    ] as const;

    const rgba = buildSyntheticMultiColorRgba(120, 80, expectedBands);
    const firstRun = extractDominantPaletteFromRgba(rgba, 120, 80, 6);
    const secondRun = extractDominantPaletteFromRgba(rgba, 120, 80, 6);

    expect(firstRun).toEqual(secondRun);
    expect(firstRun.length).toBe(5);

    // 各帯の色が近い代表色として確実に回収され、透過マゼンタ (#FF00FF) は一切混入しない
    for (const band of expectedBands) {
      const matched = firstRun.some((swatch) => colorDistance(swatch.hex, band.hex) < 16);
      expect(matched).toBe(true);
    }
    const leakedMagenta = firstRun.some((swatch) => colorDistance(swatch.hex, "#FF00FF") < 40);
    expect(leakedMagenta).toBe(false);

    // 占有率の降順で並び、日本語のトーン名が付与される
    for (let i = 1; i < firstRun.length; i += 1) {
      expect(firstRun[i - 1].ratio).toBeGreaterThanOrEqual(firstRun[i].ratio);
    }
    for (const swatch of firstRun) {
      expect(swatch.hex).toMatch(/^#[0-9A-F]{6}$/);
      expect(swatch.percent).toBeGreaterThanOrEqual(1);
      expect(swatch.name.length).toBeGreaterThan(0);
    }
  });

  it("シナリオ 2: 補色・類似色・トライアドの調和色生成と WCAG 2.1 コントラスト比および視認性判定が正確に動作する", () => {
    const harmonies = generateColorHarmonies("#FF0000");
    expect(harmonies.baseHex).toBe("#FF0000");
    expect(harmonies.complementary[0]?.hex).toBe("#00FFFF");
    expect(harmonies.analogous.map((c) => c.hex)).toEqual(["#FF0080", "#FF8000"]);
    expect(harmonies.triadic.map((c) => c.hex)).toEqual(["#00FF00", "#0000FF"]);
    expect(harmonies.shadesTints).toHaveLength(4);

    // WCAG 2.1 コントラスト比の厳密検証
    const maxContrast = evaluateContrastReadability("#FFFFFF", "#000000");
    expect(maxContrast.ratio).toBe(21);
    expect(maxContrast.ratioLabel).toBe("21.0:1");
    expect(maxContrast.grade).toBe("AAA");
    expect(maxContrast.summaryLabel).toBe("AAA 合格");
    expect(maxContrast.passesAaa).toBe(true);
    expect(maxContrast.passesNormalText).toBe(true);

    const poorContrast = evaluateContrastReadability("#777777", "#888888");
    expect(poorContrast.ratio).toBeLessThan(3.0);
    expect(poorContrast.grade).toBe("視認性注意");
    expect(poorContrast.passesLargeText).toBe(false);
    expect(poorContrast.passesNormalText).toBe(false);

    const aaNormal = evaluateContrastReadability("#2563EB", "#FFFFFF");
    expect(aaNormal.ratio).toBeGreaterThanOrEqual(4.5);
    expect(aaNormal.ratio).toBeLessThan(7.0);
    expect(aaNormal.grade).toBe("AA");

    const aaLarge = evaluateContrastReadability("#767676", "#EFEFEF");
    expect(aaLarge.ratio).toBeGreaterThanOrEqual(3.0);
    expect(aaLarge.ratio).toBeLessThan(4.5);
    expect(aaLarge.grade).toBe("AA（大文字）");

    // 暗い背景・明るい背景それぞれで高視認文字色を自動推奨
    const onDark = suggestReadableForeground("#141518");
    expect(onDark.bestHex).toBe("#FFFFFF");
    expect(onDark.bestRatio).toBeGreaterThan(15);
    expect(onDark.bestGrade).toBe("AAA");

    const onLight = suggestReadableForeground("#FFFDF9");
    expect(onLight.bestHex).toBe("#111318");
    expect(onLight.bestRatio).toBeGreaterThan(15);
    expect(onLight.bestGrade).toBe("AAA");
  });

  it("シナリオ 3: 独自ブランド色の保存・削除・最近使った色・抽出パレットが localStorage 経由で永続化される", () => {
    const memoryStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
    colorSwatchesActions.resetStore({ clearStorage: true });

    const brandA = colorSwatchesActions.addCustomSwatch("#0055FF", "コーポレート青");
    const brandB = colorSwatchesActions.addCustomSwatch("#FFCC00", "サムネ強調黄");
    colorSwatchesActions.recordRecentColor("#FF2E2E");
    colorSwatchesActions.recordRecentColor("#0055FF");
    colorSwatchesActions.setExtractedPalette(
      [
        { hex: "#1E3A5F", ratio: 0.52, percent: 52, name: "深い青" },
        { hex: "#C83E2B", ratio: 0.28, percent: 28, name: "落ち着いた赤" },
      ],
      "テスト写真 (1920×1080)",
    );

    expect(memoryStorage.getItem(PHOTO_COLOR_SWATCHES_STORAGE_KEY)).not.toBeNull();

    // メモリを初期化せずにストレージから再水和し、全データが復元されることを確認
    colorSwatchesActions.resetStore({ clearStorage: false });
    expect(getColorSwatchesState().customSwatches).toHaveLength(0);

    const hydrated = colorSwatchesActions.hydrateFromStorage();
    expect(hydrated.customSwatches.map((item) => item.name)).toEqual([
      "サムネ強調黄",
      "コーポレート青",
    ]);
    expect(hydrated.recentColors).toEqual(["#0055FF", "#FF2E2E"]);
    expect(hydrated.extractedPalette).toHaveLength(2);
    expect(hydrated.extractedSourceLabel).toBe("テスト写真 (1920×1080)");

    // ブランド色の削除も永続化される
    colorSwatchesActions.removeCustomSwatch(brandA.id);
    colorSwatchesActions.resetStore({ clearStorage: false });
    const afterDelete = colorSwatchesActions.hydrateFromStorage();
    expect(afterDelete.customSwatches.map((item) => item.id)).toEqual([brandB.id]);
  });

  it("シナリオ 4: LayerTransformEffectsPanel 内に既定折りたたみ (<details>) で搭載され、展開時の定番4パレット・調和色・コントラスト表示とテキスト／図形／単色レイヤーへのワンクリック適用が動作する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Swatches_Scenario_328",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    if (!client.addTextLayer || !client.addShapeLayer) {
      throw new Error("Browser studio client must expose addTextLayer and addShapeLayer");
    }
    const withText = await client.addTextLayer({
      projectId: baseProject.id,
      name: "見出しタイトル",
      spec: {
        text: "新商品リリース",
        fontFamily: "Noto Sans JP",
        fontSize: 72,
        colorHex: "#FFFFFF",
        align: "center",
        lineHeight: 1.2,
        outlineColorHex: "#141518",
        outlineWidth: 3,
      },
    });
    const withShape = await client.addShapeLayer({
      projectId: withText.id,
      name: "バッジ図形",
      spec: {
        kind: "rounded_rect",
        fillHex: "#4B8DF8",
        strokeHex: "#E6E8EC",
        strokeWidth: 2,
        cornerRadius: 16,
        widthPx: 320,
        heightPx: 120,
      },
    });
    const project = await client.addLayer({
      projectId: withShape.id,
      name: "単色背景",
      kind: "solid_fill",
      fillHex: "#1E293B",
    });

    const textLayer = project.layers.find((item) => item.kind === "text") as LayerDto_Serialize;
    const shapeLayer = project.layers.find((item) => Boolean(item.shapeSpec)) as LayerDto_Serialize;
    const solidLayer = project.layers.find(
      (item) => item.kind === "solid_fill" && !item.shapeSpec,
    ) as LayerDto_Serialize;

    const studio = buildMockStudioController(project, {
      selectedLayerId: textLayer.id,
    });

    // 既定状態では <details> が折りたたみ状態（open 属性なし）で描画される
    const collapsedHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, {
        studio,
        layer: textLayer,
      }),
    );
    const detailsTagMatch = collapsedHtml.match(
      /<details[^>]*data-testid="color-swatches-details"[^>]*>/,
    );
    expect(detailsTagMatch).not.toBeNull();
    expect(detailsTagMatch?.[0]).not.toMatch(/\sopen(?:=|[\s>])/);
    expect(collapsedHtml).toContain("スウォッチ・配色パレット");

    // 展開状態のパネルで定番 4 パレット・調和色・WCAG コントラスト判定が自然な日本語で表示される
    const expandedHtml = renderToStaticMarkup(
      createElement(ColorSwatchesPanel, {
        studio,
        layer: textLayer,
        initialOpen: true,
        hasTextTarget: true,
      }),
    );
    expect(expandedHtml).toContain('data-testid="color-swatches-panel"');
    for (const palette of BUILTIN_COLOR_PALETTES) {
      expect(expandedHtml).toContain(palette.label);
    }
    expect(expandedHtml).toContain("配色提案（調和色）");
    expect(expandedHtml).toContain("コントラスト比");
    expect(expandedHtml).toContain("読みやすさ判定");
    expect(expandedHtml).toContain("推奨文字色を適用");

    // テキストレイヤーへのワンクリック色適用（文字色）
    let capturedTextPatch: TextLayerUpdatePatch | null = null;
    const textState = resolveTextEditorStateFromLayer(textLayer);
    const nextTextPatch = buildTextLayerUpdatePatch(
      textLayer,
      { ...textState, colorHex: "#ffd600" },
      textLayer.effects ?? [],
    );
    await executeUpdateTextLayer(studio, textLayer, nextTextPatch, (patch) => {
      capturedTextPatch = patch;
    });
    expect(capturedTextPatch).not.toBeNull();
    expect(
      (capturedTextPatch as unknown as TextLayerUpdatePatch).textSpec.colorHex.toUpperCase(),
    ).toBe("#FFD600");

    // 図形レイヤーへのワンクリック色適用（図形塗り色）
    let capturedShapePatch: ShapeLayerUpdatePatch | null = null;
    const shapeState = resolveShapeEditorStateFromLayer(shapeLayer, {
      width: 1920,
      height: 1080,
    });
    const nextShapePatch = buildShapeLayerUpdatePatch(
      shapeLayer,
      { ...shapeState, fillEnabled: true, fillHex: "#ff2e2e" },
      { width: 1920, height: 1080 },
      shapeLayer.transform,
    );
    await executeUpdateShapeLayer(studio, shapeLayer, nextShapePatch, (patch) => {
      capturedShapePatch = patch;
    });
    expect(capturedShapePatch).not.toBeNull();
    expect(
      (capturedShapePatch as unknown as ShapeLayerUpdatePatch).shapeSpec.fillHex?.toUpperCase(),
    ).toBe("#FF2E2E");

    // 単色塗りレイヤーへの非破壊ワンクリック適用
    gradientPatternActions.updateLayerGradient(
      solidLayer.id,
      {
        enabled: true,
        kind: "linear",
        opacity: 1,
        blendMode: "normal",
        reverse: false,
        stops: [
          { offset: 0, color: "#0d5c63", opacity: 1 },
          { offset: 1, color: "#0d5c63", opacity: 1 },
        ],
      },
      project.id,
    );
    const resolvedSolid = resolveLayerGradientPattern(
      getGradientPatternState(),
      solidLayer.id,
      project.id,
    );
    expect(resolvedSolid.gradient.enabled).toBe(true);
    expect(resolvedSolid.gradient.stops[0]?.color.toLowerCase()).toBe("#0d5c63");
  });

  it("シナリオ 5 (Issue #357): 写真レイヤーから文字・図形・単色レイヤーへ切り替えた瞬間に適用先が自動追従し、同一レイヤー上の手動選択は維持され、定番チップ名も720p幅で収まる", () => {
    const textOptions = [
      { id: "text_color" },
      { id: "text_outline" },
      { id: "foreground" },
      { id: "contrast_bg" },
    ] as const;
    const shapeOptions = [
      { id: "shape_fill" },
      { id: "shape_stroke" },
      { id: "foreground" },
      { id: "contrast_bg" },
    ] as const;
    const lineShapeOptions = [
      { id: "shape_stroke" },
      { id: "foreground" },
      { id: "contrast_bg" },
    ] as const;
    const solidOptions = [
      { id: "solid_fill" },
      { id: "foreground" },
      { id: "contrast_bg" },
    ] as const;
    const imageOptions = [{ id: "foreground" }, { id: "contrast_bg" }] as const;

    // 1. 写真レイヤー (前景色) -> 文字レイヤー選択で即座に「文字色」へ自動切替
    expect(
      resolveNextSwatchApplyTarget({
        prevTarget: "foreground",
        prevLayerId: "layer_photo_1",
        prevDefaultTarget: "foreground",
        nextLayerId: "layer_text_1",
        nextDefaultTarget: "text_color",
        nextTargetOptions: textOptions,
      }),
    ).toBe("text_color");

    // 2. 同じ文字レイヤー上で手動選択した「縁取り」「背景比較」「前景色」は維持される
    for (const manualTarget of ["text_outline", "contrast_bg", "foreground"] as const) {
      expect(
        resolveNextSwatchApplyTarget({
          prevTarget: manualTarget,
          prevLayerId: "layer_text_1",
          prevDefaultTarget: "text_color",
          nextLayerId: "layer_text_1",
          nextDefaultTarget: "text_color",
          nextTargetOptions: textOptions,
        }),
      ).toBe(manualTarget);
    }

    // 3. 写真レイヤーまたは文字レイヤー -> 図形レイヤー選択で「図形塗り」へ自動切替
    expect(
      resolveNextSwatchApplyTarget({
        prevTarget: "foreground",
        prevLayerId: "layer_photo_1",
        prevDefaultTarget: "foreground",
        nextLayerId: "layer_shape_1",
        nextDefaultTarget: "shape_fill",
        nextTargetOptions: shapeOptions,
      }),
    ).toBe("shape_fill");

    // 4. 同じ図形レイヤーで線種別 (line) へ切り替わると「枠線色」へ追従
    expect(
      resolveNextSwatchApplyTarget({
        prevTarget: "shape_fill",
        prevLayerId: "layer_shape_1",
        prevDefaultTarget: "shape_fill",
        nextLayerId: "layer_shape_1",
        nextDefaultTarget: "shape_stroke",
        nextTargetOptions: lineShapeOptions,
      }),
    ).toBe("shape_stroke");

    // 5. 単色塗りレイヤーへ移ると「単色塗り」、写真レイヤーへ戻ると「前景色」へ自動切替
    expect(
      resolveNextSwatchApplyTarget({
        prevTarget: "foreground",
        prevLayerId: "layer_photo_1",
        prevDefaultTarget: "foreground",
        nextLayerId: "layer_solid_1",
        nextDefaultTarget: "solid_fill",
        nextTargetOptions: solidOptions,
      }),
    ).toBe("solid_fill");

    expect(
      resolveNextSwatchApplyTarget({
        prevTarget: "solid_fill",
        prevLayerId: "layer_solid_1",
        prevDefaultTarget: "solid_fill",
        nextLayerId: "layer_photo_1",
        nextDefaultTarget: "foreground",
        nextTargetOptions: imageOptions,
      }),
    ).toBe("foreground");

    // 6. 全定番パレットの色名が 1280×720 4列チップ幅で省略されないコンパクト長（5文字以内）に収まる
    for (const palette of BUILTIN_COLOR_PALETTES) {
      for (const swatch of palette.swatches) {
        expect(swatch.name.length).toBeLessThanOrEqual(5);
      }
    }
  });
});
