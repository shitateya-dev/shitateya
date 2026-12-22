import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import { photoProActions } from "../features/photo/photoProStore";
import { RetouchHealPanel } from "../features/photo/RetouchHealPanel";
import {
  applyRetouchStrokesToImageData,
  type CloneStampStroke,
  computeRadialFalloff,
  hasActiveRetouchHeal,
  radiusPxToNormalized,
  type SpotHealStroke,
} from "../features/photo/retouchHealEngine";
import {
  getRetouchHealState,
  PHOTO_RETOUCH_HEAL_STORAGE_KEY,
  resolveLayerRetouchHeal,
  resolveProjectRetouchHealMap,
  retouchHealActions,
} from "../features/photo/retouchHealStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function installMockLocalStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  return storage;
}

function getPixel(buf: PixelBufferLike, x: number, y: number): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

function setPixel(
  buf: PixelBufferLike,
  x: number,
  y: number,
  rgba: readonly [number, number, number, number],
): void {
  const idx = (y * buf.width + x) * 4;
  buf.data[idx] = rgba[0];
  buf.data[idx + 1] = rgba[1];
  buf.data[idx + 2] = rgba[2];
  buf.data[idx + 3] = rgba[3];
}

function buffersEqual(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function createGradientDustBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      // Smooth warm gradient centered at RGB(200, 150, 120)
      const dx = (x - cx) / Math.max(1, width);
      const dy = (y - cy) / Math.max(1, height);
      data[idx] = Math.round(200 + dx * 24 + dy * 12);
      data[idx + 1] = Math.round(150 + dx * 18 + dy * 10);
      data[idx + 2] = Math.round(120 + dx * 14 + dy * 8);
      data[idx + 3] = 255;
    }
  }
  const buf: PixelBufferLike = { width, height, data };
  // Inject a stark black dust spot (RGB 0,0,0) in center (radius 5px)
  for (let y = cy - 5; y <= cy + 5; y += 1) {
    for (let x = cx - 5; x <= cx + 5; x += 1) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= 25) {
        setPixel(buf, x, y, [0, 0, 0, 255]);
      }
    }
  }
  return buf;
}

function createTwoRegionMotifBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const buf: PixelBufferLike = { width, height, data };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x < width / 2) {
        // Left region: vivid red & gold checkered/striped motif
        const isGold = Math.floor(x / 4) % 2 === Math.floor(y / 4) % 2;
        setPixel(buf, x, y, isGold ? [242, 198, 42, 255] : [224, 38, 46, 255]);
      } else {
        // Right region: plain neutral gray
        setPixel(buf, x, y, [118, 122, 128, 255]);
      }
    }
  }
  return buf;
}

function createRasterMockCanvas(
  width: number,
  height: number,
  seedImage?: PixelBufferLike,
): { canvas: HTMLCanvasElement; buffer: PixelBufferLike } {
  const buffer: PixelBufferLike = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };

  let fillStyle = "#141518";
  const ctx = {
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    rect: () => {},
    clip: () => {},
    stroke: () => {},
    fill: () => {},
    setLineDash: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    set fillStyle(val: string) {
      fillStyle = val;
    },
    get fillStyle() {
      return fillStyle;
    },
    strokeStyle: "#ffffff",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    clearRect: () => {
      buffer.data.fill(0);
    },
    fillRect: () => {
      if (seedImage && seedImage.width === width && seedImage.height === height) {
        buffer.data.set(seedImage.data);
      } else {
        for (let i = 0; i < buffer.data.length; i += 4) {
          buffer.data[i] = 20;
          buffer.data[i + 1] = 21;
          buffer.data[i + 2] = 24;
          buffer.data[i + 3] = 255;
        }
      }
    },
    drawImage: (src: unknown) => {
      const srcBuf = (src as { __buffer?: PixelBufferLike })?.__buffer;
      if (srcBuf && srcBuf.data.length === buffer.data.length) {
        buffer.data.set(srcBuf.data);
      } else if (seedImage && seedImage.data.length === buffer.data.length) {
        buffer.data.set(seedImage.data);
      }
    },
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    getImageData: () => ({
      width: buffer.width,
      height: buffer.height,
      data: new Uint8ClampedArray(buffer.data),
    }),
    putImageData: (imgData: PixelBufferLike) => {
      buffer.data.set(imgData.data);
    },
  };

  const canvas = {
    width,
    height,
    __buffer: buffer,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;

  return { canvas, buffer };
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  return {
    project,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    clientMode: "browser",
    density: "laptop",
    activeTool: "select",
    zoom: 1,
    fitMode: true,
    compareBefore: false,
    showSafeGuides: false,
    histogram: null,
    loadedImages: new Map(),
    compactDrawer: null,
    selectLayer: () => {},
    setActiveTool: () => {},
    setZoom: () => {},
    zoomFit: () => {},
    toggleCompareBefore: () => {},
    toggleSafeGuides: () => {},
    applyMasterAdjustment: async () => {},
    applyCrop: async () => {},
    setCompactDrawer: () => {},
    setCursorInfo: () => {},
    ...overrides,
  } as unknown as StudioStateController;
}

describe("Issue #366: 非破壊スポット修復ブラシ＆コピースタンプレタッチスタジオ", () => {
  beforeEach(() => {
    installMockLocalStorage();
    retouchHealActions.resetAllForTests();
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  afterEach(() => {
    retouchHealActions.resetAllForTests();
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  it("シナリオ 1: 明るいグラデーション写真中央の黒ゴミ（RGB 0,0,0）をスポット修復すると周囲の色味（200,150,120）へ自然収束し、外側ピクセルと無効時はビット同一に保たれる", () => {
    const width = 96;
    const height = 96;
    const buf = createGradientDustBuffer(width, height);
    const originalSnapshot = new Uint8ClampedArray(buf.data);

    // 修復前：中央ピクセルは真っ黒なダストスポット
    expect(getPixel(buf, 48, 48)).toEqual([0, 0, 0, 255]);

    // 空配列・enabled=false ではゼロオーバーヘッド no-op（全ピクセル完全一致）
    expect(applyRetouchStrokesToImageData(buf, [])).toBe(false);
    expect(buffersEqual(buf.data, originalSnapshot)).toBe(true);

    const spotStroke: SpotHealStroke = {
      id: "heal_center_dust",
      kind: "spot_heal",
      points: [{ x: 48 / (width - 1), y: 48 / (height - 1) }],
      radius: radiusPxToNormalized(12, width, height),
      hardness: 75,
      opacity: 100,
      blendStrength: 85,
    };

    expect(applyRetouchStrokesToImageData(buf, [spotStroke], { enabled: false })).toBe(false);
    expect(buffersEqual(buf.data, originalSnapshot)).toBe(true);

    // スポット修復を適用
    expect(applyRetouchStrokesToImageData(buf, [spotStroke])).toBe(true);

    const [healedR, healedG, healedB, healedA] = getPixel(buf, 48, 48);
    expect(Math.abs(healedR - 200)).toBeLessThan(12);
    expect(Math.abs(healedG - 150)).toBeLessThan(12);
    expect(Math.abs(healedB - 120)).toBeLessThan(12);
    expect(healedA).toBe(255);

    // ダスト縁のピクセルも黒が残らず自然になじむ
    const [innerR, innerG, innerB] = getPixel(buf, 46, 48);
    expect(Math.abs(innerR - 200)).toBeLessThan(14);
    expect(Math.abs(innerG - 150)).toBeLessThan(14);
    expect(Math.abs(innerB - 120)).toBeLessThan(14);

    // ストローク半径外のピクセルは 1 ビットも改変されない
    for (const [ox, oy] of [
      [4, 4],
      [90, 4],
      [4, 90],
      [90, 90],
      [48, 12],
      [12, 48],
    ]) {
      const idx = (oy * width + ox) * 4;
      expect(getPixel(buf, ox, oy)).toEqual([
        originalSnapshot[idx],
        originalSnapshot[idx + 1],
        originalSnapshot[idx + 2],
        originalSnapshot[idx + 3],
      ]);
    }
  });

  it("シナリオ 2: 左側の赤・金モチーフを右側のグレー領域へコピースタンプ転写すると質感・不透明度・硬さフェザーが正確に反映される", () => {
    const width = 96;
    const height = 96;
    const hardBuf = createTwoRegionMotifBuffer(width, height);
    const softHalfOpacityBuf = createTwoRegionMotifBuffer(width, height);
    const baselineSnapshot = new Uint8ClampedArray(hardBuf.data);

    const srcX = 24;
    const srcY = 48;
    const dstX = 72;
    const dstY = 48;

    // 転写前は右側がニュートラルグレー
    expect(getPixel(hardBuf, dstX, dstY)).toEqual([118, 122, 128, 255]);
    const expectedCenterSrc = getPixel(hardBuf, srcX, srcY);
    const expectedNeighborSrc = getPixel(hardBuf, srcX + 4, srcY);
    expect(expectedCenterSrc).not.toEqual(expectedNeighborSrc);

    // 1. 不透明度 100% / 硬さ 90% でくっきり転写
    const hardClone: CloneStampStroke = {
      id: "clone_motif_full",
      kind: "clone_stamp",
      source: { x: srcX / (width - 1), y: srcY / (height - 1) },
      targetStart: { x: dstX / (width - 1), y: dstY / (height - 1) },
      points: [
        { x: dstX / (width - 1), y: dstY / (height - 1) },
        { x: (dstX + 4) / (width - 1), y: dstY / (height - 1) },
      ],
      radius: radiusPxToNormalized(12, width, height),
      hardness: 90,
      opacity: 100,
      aligned: true,
    };
    expect(applyRetouchStrokesToImageData(hardBuf, [hardClone])).toBe(true);

    // 中心と4px隣に赤・金モチーフの色が正確に複製される
    expect(getPixel(hardBuf, dstX, dstY)).toEqual(expectedCenterSrc);
    expect(getPixel(hardBuf, dstX + 4, dstY)).toEqual(expectedNeighborSrc);

    // 2. 不透明度 50% / 硬さ 20% のソフトブラシでは中心が半透明合成、外周へ向かい滑らかに減衰する
    const softClone: CloneStampStroke = {
      ...hardClone,
      id: "clone_motif_soft",
      points: [{ x: dstX / (width - 1), y: dstY / (height - 1) }],
      hardness: 20,
      opacity: 50,
    };
    expect(applyRetouchStrokesToImageData(softHalfOpacityBuf, [softClone])).toBe(true);
    const [softCenterR] = getPixel(softHalfOpacityBuf, dstX, dstY);
    const expectedMidR = Math.round(118 * 0.5 + expectedCenterSrc[0] * 0.5);
    expect(Math.abs(softCenterR - expectedMidR)).toBeLessThanOrEqual(2);

    // 外周エッジ付近は中心よりブレンドが弱い（フェザー減衰）
    expect(computeRadialFalloff(0.8, 20)).toBeLessThan(computeRadialFalloff(0.3, 20));
    expect(computeRadialFalloff(0.8, 20)).toBeGreaterThan(0);

    // ブラシ外のピクセルは完全未変更
    const untouchedIdx = (8 * width + 88) * 4;
    expect(getPixel(hardBuf, 88, 8)).toEqual([
      baselineSnapshot[untouchedIdx],
      baselineSnapshot[untouchedIdx + 1],
      baselineSnapshot[untouchedIdx + 2],
      baselineSnapshot[untouchedIdx + 3],
    ]);
  });

  it("シナリオ 3: undoLastStroke・enabled=false・元画像と比較・clearStrokes および renderPhotoProToCanvas で元ピクセルがビット同一に復元される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Retouch_Undo_Restore_366",
      canvas: { width: 96, height: 96, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "ポートレート写真.png",
      kind: "image",
      sourcePath: "/samples/dust_portrait.png",
    });
    const layerId = project.layers[0].id;
    const seedPhoto = createGradientDustBuffer(96, 96);

    const renderWithCurrentStore = (bypassAdjustment = false) => {
      const target = createRasterMockCanvas(96, 96, seedPhoto);
      renderPhotoProToCanvas(target.canvas, project, new Map(), {
        bypassAdjustment,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        activeLayerId: layerId,
        createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seedPhoto).canvas,
      });
      return target.buffer;
    };

    // ベースライン描画
    const baselineBuf = renderWithCurrentStore();
    expect(getPixel(baselineBuf, 48, 48)).toEqual([0, 0, 0, 255]);

    // ストローク追加 → ライブレンダラ出力で黒ゴミが修復される
    retouchHealActions.appendStroke(
      layerId,
      {
        id: "stroke_heal_1",
        kind: "spot_heal",
        points: [{ x: 0.5, y: 0.5 }],
        radius: 0.125,
        hardness: 75,
        opacity: 100,
        blendStrength: 85,
      },
      project.id,
    );
    const healedBuf = renderWithCurrentStore();
    expect(buffersEqual(healedBuf.data, baselineBuf.data)).toBe(false);
    expect(Math.abs(getPixel(healedBuf, 48, 48)[0] - 200)).toBeLessThan(12);

    // bypassAdjustment=true（分割比較 Before 側）は元画像ビット同一
    const splitBeforeBuf = renderWithCurrentStore(true);
    expect(buffersEqual(splitBeforeBuf.data, baselineBuf.data)).toBe(true);

    // 「元画像と比較」トグル ON → 元画像ビット同一
    retouchHealActions.setShowBeforeOriginal(layerId, true, project.id);
    const compareBeforeBuf = renderWithCurrentStore();
    expect(buffersEqual(compareBeforeBuf.data, baselineBuf.data)).toBe(true);
    retouchHealActions.setShowBeforeOriginal(layerId, false, project.id);

    // enabled = false（一時無効）→ 元画像ビット同一
    retouchHealActions.toggleEnabled(layerId, project.id);
    expect(resolveLayerRetouchHeal(getRetouchHealState(), layerId, project.id).enabled).toBe(false);
    expect(
      hasActiveRetouchHeal(resolveLayerRetouchHeal(getRetouchHealState(), layerId, project.id)),
    ).toBe(false);
    const disabledBuf = renderWithCurrentStore();
    expect(buffersEqual(disabledBuf.data, baselineBuf.data)).toBe(true);

    // 再有効化 → 修復結果が戻る
    retouchHealActions.toggleEnabled(layerId, project.id);
    const reenabledBuf = renderWithCurrentStore();
    expect(buffersEqual(reenabledBuf.data, healedBuf.data)).toBe(true);

    // undoLastStroke → 元画像ビット同一
    retouchHealActions.undoLastStroke(layerId, project.id);
    expect(
      resolveLayerRetouchHeal(getRetouchHealState(), layerId, project.id).strokes,
    ).toHaveLength(0);
    const undoneBuf = renderWithCurrentStore();
    expect(buffersEqual(undoneBuf.data, baselineBuf.data)).toBe(true);

    // クイック試し修復 → clearStrokes で元画像ビット同一
    retouchHealActions.applyQuickDemoHeal(layerId, project.id);
    expect(
      resolveLayerRetouchHeal(getRetouchHealState(), layerId, project.id).strokes,
    ).toHaveLength(1);
    retouchHealActions.clearStrokes(layerId, project.id);
    const clearedBuf = renderWithCurrentStore();
    expect(buffersEqual(clearedBuf.data, baselineBuf.data)).toBe(true);
  });

  it("シナリオ 4: localStorage 永続化・参照安定スナップショット・PhotoInspector 初期折りたたみ <details>・純日本語 UI と基準点十字マーカーが破綻なく描画される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Retouch_Persist_UI_366",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "商品カット.jpg",
      kind: "image",
      sourcePath: "/samples/product.jpg",
    });
    const layerId = project.layers[0].id;

    // 1. ストア更新 & localStorage 永続化 & 参照安定性
    retouchHealActions.setMode(layerId, "clone_stamp", project.id);
    retouchHealActions.setBrushParams(
      layerId,
      { radiusPx: 42, hardness: 55, opacity: 85, aligned: false },
      project.id,
    );
    retouchHealActions.setCloneSource(layerId, { x: 0.25, y: 0.4 }, project.id);
    retouchHealActions.appendStroke(
      layerId,
      {
        id: "persisted_clone_1",
        kind: "clone_stamp",
        source: { x: 0.25, y: 0.4 },
        targetStart: { x: 0.65, y: 0.4 },
        points: [{ x: 0.65, y: 0.4 }],
        radius: 0.06,
        hardness: 55,
        opacity: 85,
        aligned: false,
      },
      project.id,
    );

    const snap1 = getRetouchHealState();
    const snap2 = getRetouchHealState();
    expect(snap1).toBe(snap2);
    const map1 = resolveProjectRetouchHealMap(snap1, project.id);
    const map2 = resolveProjectRetouchHealMap(snap2, project.id);
    expect(map1).toBe(map2);

    expect(globalThis.localStorage.getItem(PHOTO_RETOUCH_HEAL_STORAGE_KEY)).toContain(
      `${project.id}::${layerId}`,
    );

    // ストレージ再読込で完全復元される
    retouchHealActions.reloadFromStorage();
    const restored = resolveLayerRetouchHeal(getRetouchHealState(), layerId, project.id);
    expect(restored.activeMode).toBe("clone_stamp");
    expect(restored.radiusPx).toBe(42);
    expect(restored.hardness).toBe(55);
    expect(restored.opacity).toBe(85);
    expect(restored.aligned).toBe(false);
    expect(restored.cloneSource).toEqual({ x: 0.25, y: 0.4 });
    expect(restored.strokes).toHaveLength(1);

    // 2. PhotoInspector カテゴリ不変条件＆初期折りたたみ <details open={false}> 検証
    expect(PHOTO_INSPECTOR_CATEGORIES).toHaveLength(4);
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((c) => c.id === "effects");
    expect(effectsCat?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const studio = buildMockStudioController(project, {
      selectedLayerId: layerId,
      density: "laptop",
    });
    const inspectorHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    const detailsTag = inspectorHtml.match(
      /<details[^>]*data-testid="photo-inspector-retouch-heal-section"[^>]*>/,
    );
    expect(detailsTag).not.toBeNull();
    expect(detailsTag?.[0]).not.toContain(" open");
    expect(inspectorHtml).toContain("スポット修復・コピースタンプ");

    // 3. RetouchHealPanel の純日本語 UI（英語専門略語ゼロ・見切れ防止 whitespace-nowrap）
    const panelHtml = renderToStaticMarkup(
      createElement(RetouchHealPanel, {
        state: restored,
        layerName: project.layers[0].name,
        paintActive: true,
        pickingCloneSource: false,
        onSetMode: () => {},
        onUpdateBrushParams: () => {},
        onTogglePaintActive: () => {},
        onStartPickCloneSource: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onUndoLastStroke: () => {},
        onClearStrokes: () => {},
        onQuickDemoHeal: () => {},
      }),
    );
    for (const label of [
      "スポット修復",
      "コピースタンプ",
      "レタッチ描画を終了",
      "基準点を指定",
      "サイズ",
      "硬さ",
      "不透明度",
      "基準点を連動",
      "元画像と比較",
      "1つ戻す",
      "すべて戻す",
    ]) {
      expect(panelHtml).toContain(label);
    }
    expect(panelHtml).not.toContain("Hardness");
    expect(panelHtml).not.toContain("Aligned");
    expect(panelHtml).not.toContain("Spot Healing");

    // 4. PhotoViewport でレタッチ描画モード有効時にコピー基準点十字マーカーとライブHUDが描画される
    retouchHealActions.setPaintActive(true);
    const viewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(viewportHtml).toContain('data-testid="retouch-clone-source-marker"');
    expect(viewportHtml).toContain('data-retouch-source-x="0.250"');
    expect(viewportHtml).toContain('data-retouch-source-y="0.400"');
    expect(viewportHtml).toContain('data-testid="retouch-active-hud"');
  });
});
