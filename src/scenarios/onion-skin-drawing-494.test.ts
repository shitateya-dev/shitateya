import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { OnionSkinPanel } from "../features/photo/OnionSkinPanel";
import {
  createDefaultOnionSkinProjectState,
  createPressureStroke,
  exportOnionSkinFramePixels,
  findAdjacentDrawingFrameIndex,
  measureStrokeJitter,
  type OnionSkinProjectState,
  type OnionSkinRgbaBuffer,
  type PressureStrokePoint,
  renderOnionSkinPreviewFrame,
  renderSingleDrawingBuffer,
  resolveOnionSkinNeighbors,
  smoothPressureStroke,
} from "../features/photo/onionSkinEngine";
import {
  getOnionSkinState,
  onionSkinActions,
  PHOTO_ONION_SKIN_STORAGE_KEY,
  resolveProjectOnionSkin,
} from "../features/photo/onionSkinStore";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

interface MockCanvasHarness {
  readonly canvas: HTMLCanvasElement;
  readonly buffer: PixelBufferLike;
}

function createWhiteBuffer(width: number, height: number): OnionSkinRgbaBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function createPixelCanvasHarness(
  width: number,
  height: number,
  initialRgba?: Uint8ClampedArray,
): MockCanvasHarness {
  const data = initialRgba
    ? new Uint8ClampedArray(initialRgba)
    : createWhiteBuffer(width, height).data;
  const buffer: PixelBufferLike = { width, height, data };

  let fillStyle = "#ffffff";
  const parseHex = (style: string): [number, number, number, number] => {
    const m = /^#([0-9a-fA-F]{6})$/.exec((style || "").trim());
    if (m) {
      const hex = m[1];
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
        255,
      ];
    }
    return [255, 255, 255, 255];
  };

  const ctx = {
    canvas: null as unknown as HTMLCanvasElement,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    rect() {},
    ellipse() {},
    fill() {},
    stroke() {},
    clip() {},
    drawImage() {},
    clearRect() {
      data.fill(0);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const [r, g, b, a] = parseHex(fillStyle);
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * width + px) * 4;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = a;
        }
      }
    },
    getImageData() {
      return { width, height, data: new Uint8ClampedArray(data) };
    },
    putImageData(img: PixelBufferLike) {
      data.set(img.data);
    },
  };

  const canvas = {
    width,
    height,
    __buffer: buffer,
    getContext() {
      return ctx;
    },
  } as unknown as HTMLCanvasElement;
  ctx.canvas = canvas;

  return { canvas, buffer };
}

function getPixel(
  buf: OnionSkinRgbaBuffer | PixelBufferLike,
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

function countPixelsInRegion(
  buf: OnionSkinRgbaBuffer | PixelBufferLike,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  predicate: (r: number, g: number, b: number, a: number) => boolean,
): number {
  let count = 0;
  for (let y = Math.max(0, y0); y <= Math.min(buf.height - 1, y1); y += 1) {
    for (let x = Math.max(0, x0); x <= Math.min(buf.width - 1, x1); x += 1) {
      const [r, g, b, a] = getPixel(buf, x, y);
      if (predicate(r, g, b, a)) count += 1;
    }
  }
  return count;
}

function measureVerticalInkThickness(
  buf: OnionSkinRgbaBuffer | PixelBufferLike,
  x: number,
  darkThreshold = 120,
): number {
  let count = 0;
  for (let y = 0; y < buf.height; y += 1) {
    const [r, g, b] = getPixel(buf, x, y);
    if ((r + g + b) / 3 < darkThreshold) {
      count += 1;
    }
  }
  return count;
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

async function createMinimalPhotoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
  const client = createBrowserStudioClient();
  const base = await client.createProject({
    name: "作画カット確認",
    canvas: {
      width: 160,
      height: 120,
      fps: 24,
      backgroundHex: "#FFFFFF",
    },
  });
  const withLayer = await client.addLayer({
    projectId: base.id,
    name: "作画用紙",
    kind: "solid_fill",
    fillHex: "#FFFFFF",
  });
  return {
    ...withLayer,
    id: projectId,
    canvas: {
      ...withLayer.canvas,
      width: 160,
      height: 120,
      backgroundHex: "#FFFFFF",
    },
  };
}

function buildThreeDrawingTurnaroundState(): OnionSkinProjectState {
  const base = createDefaultOnionSkinProjectState();
  // 絵 A: 左縦線 (x = 0.20, y = 0.20..0.80)
  const strokeA = createPressureStroke({
    id: "base_a",
    colorHex: "#111827",
    baseWidthPx: 6,
    stabilization: 0,
    rawPoints: [
      { x: 0.2, y: 0.2, pressure: 0.9 },
      { x: 0.2, y: 0.8, pressure: 0.9 },
    ],
  });
  // 絵 B: 中央縦線 (x = 0.50, y = 0.20..0.80)
  const strokeB = createPressureStroke({
    id: "base_b",
    colorHex: "#111827",
    baseWidthPx: 6,
    stabilization: 0,
    rawPoints: [
      { x: 0.5, y: 0.2, pressure: 0.9 },
      { x: 0.5, y: 0.8, pressure: 0.9 },
    ],
  });
  // 絵 C: 右縦線 (x = 0.80, y = 0.20..0.80)
  const strokeC = createPressureStroke({
    id: "base_c",
    colorHex: "#111827",
    baseWidthPx: 6,
    stabilization: 0,
    rawPoints: [
      { x: 0.8, y: 0.2, pressure: 0.9 },
      { x: 0.8, y: 0.8, pressure: 0.9 },
    ],
  });

  return {
    ...base,
    config: {
      ...base.config,
      enabled: true,
      beforeCount: 2,
      afterCount: 2,
      beforeColor: "#3B82F6",
      afterColor: "#22C55E",
      startOpacity: 0.55,
      stepOpacity: 0.2,
      skipHoldFrames: true,
      ignoreWhitePaper: true,
    },
    frames: [
      { frameId: "f0", drawingId: "drawing_a", label: "1" },
      { frameId: "f1", drawingId: "drawing_a", label: "2" },
      { frameId: "f2", drawingId: "drawing_a", label: "3" },
      { frameId: "f3", drawingId: "drawing_b", label: "4" },
      { frameId: "f4", drawingId: "drawing_b", label: "5" },
      { frameId: "f5", drawingId: "drawing_c", label: "6" },
    ],
    currentFrameIndex: 3,
    drawings: {
      drawing_a: {
        drawingId: "drawing_a",
        label: "絵 A",
        baseStrokes: [strokeA],
        strokes: [],
      },
      drawing_b: {
        drawingId: "drawing_b",
        label: "絵 B",
        baseStrokes: [strokeB],
        strokes: [],
      },
      drawing_c: {
        drawingId: "drawing_c",
        label: "絵 C",
        baseStrokes: [strokeC],
        strokes: [],
      },
    },
  };
}

describe("Issue #494 利用者シナリオ: オニオンスキン・前後の絵めくり・筆圧と線補正の保存", () => {
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    onionSkinActions.resetAllForTest(true);
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ 1（クローズ条件 1）: 止め区間を含むコマ列で前後の異なる絵を色と濃さで区別表示し、絵めくりと現在絵のみの描き込み（前後絵保護）が成立する", () => {
    const projectId = "proj_onion_494_s1";
    const initialState = buildThreeDrawingTurnaroundState();
    onionSkinActions.replaceProjectState(initialState, projectId, false);

    // 1. 止め区間スキップ ON で現在コマ 3（絵 B）と止めコマ 4（絵 B）の両方から前=絵 A / 次=絵 C が解決される
    const state = resolveProjectOnionSkin(getOnionSkinState(), projectId);
    const neighborsAtB = resolveOnionSkinNeighbors(state.frames, 3, state.config);
    expect(neighborsAtB.map((n) => [n.direction, n.drawingId, n.distance])).toEqual([
      ["before", "drawing_a", 1],
      ["after", "drawing_c", 1],
    ]);

    const neighborsAtBHold = resolveOnionSkinNeighbors(state.frames, 4, state.config);
    expect(neighborsAtBHold.map((n) => [n.direction, n.drawingId, n.distance])).toEqual([
      ["before", "drawing_a", 1],
      ["after", "drawing_c", 1],
    ]);

    // 対照: 止め区間スキップ OFF では直後の止めコマ 4（絵 B 自身）が次フレームに選ばれる
    const noSkipNeighbors = resolveOnionSkinNeighbors(state.frames, 3, {
      ...state.config,
      skipHoldFrames: false,
    });
    expect(noSkipNeighbors.find((n) => n.direction === "after")?.frameIndex).toBe(4);
    expect(noSkipNeighbors.find((n) => n.direction === "after")?.drawingId).toBe("drawing_b");

    // 2. 距離に応じた濃さ（不透明度）減衰を 2 枚前の異なる絵 Z を追加して実画素検証
    const strokeZ = createPressureStroke({
      id: "base_z",
      colorHex: "#111827",
      baseWidthPx: 6,
      stabilization: 0,
      rawPoints: [
        { x: 0.08, y: 0.2, pressure: 0.9 },
        { x: 0.08, y: 0.8, pressure: 0.9 },
      ],
    });
    const extendedState: OnionSkinProjectState = {
      ...state,
      frames: [{ frameId: "fz", drawingId: "drawing_z", label: "0" }, ...state.frames],
      currentFrameIndex: 4, // 絵 B
      drawings: {
        ...state.drawings,
        drawing_z: {
          drawingId: "drawing_z",
          label: "絵 Z",
          baseStrokes: [strokeZ],
          strokes: [],
        },
      },
    };
    const extNeighbors = resolveOnionSkinNeighbors(
      extendedState.frames,
      extendedState.currentFrameIndex,
      extendedState.config,
    );
    const before1 = extNeighbors.find((n) => n.direction === "before" && n.distance === 1);
    const before2 = extNeighbors.find((n) => n.direction === "before" && n.distance === 2);
    expect(before1?.drawingId).toBe("drawing_a");
    expect(before2?.drawingId).toBe("drawing_z");
    expect(before1 && before2 && before1.opacity > before2.opacity).toBe(true);

    // 実画素プレビュー検証: 絵 A は寒色青・絵 C は緑・2 枚前の絵 Z は絵 A より薄く（明度が高く）描画される
    const preview = renderOnionSkinPreviewFrame(createWhiteBuffer(160, 120), extendedState);
    const pxA = getPixel(preview, Math.round(0.2 * 159), 60); // 絵 A（1 枚前・青）
    const pxZ = getPixel(preview, Math.round(0.08 * 159), 60); // 絵 Z（2 枚前・より薄い青）
    const pxB = getPixel(preview, Math.round(0.5 * 159), 60); // 絵 B（現在・黒インク）
    const pxC = getPixel(preview, Math.round(0.8 * 159), 60); // 絵 C（1 枚後・緑）

    // 絵 A: 寒色青（B チャンネルが R を大きく上回る）
    expect(pxA[2] - pxA[0]).toBeGreaterThan(50);
    // 絵 C: 緑（G チャンネルが R と B を大きく上回る）
    expect(pxC[1] - pxC[0]).toBeGreaterThan(50);
    expect(pxC[1] - pxC[2]).toBeGreaterThan(25);
    // 絵 B: 現在の黒インクが鮮明
    expect(pxB[0]).toBeLessThan(60);
    expect(pxB[1]).toBeLessThan(60);
    expect(pxB[2]).toBeLessThan(60);
    // 距離減衰: 2 枚前の絵 Z は 1 枚前の絵 A より白紙寄りで薄い（R/G 輝度が高い）
    const lumaA = 0.299 * pxA[0] + 0.587 * pxA[1] + 0.114 * pxA[2];
    const lumaZ = 0.299 * pxZ[0] + 0.587 * pxZ[1] + 0.114 * pxZ[2];
    expect(lumaZ).toBeGreaterThan(lumaA + 15);

    // 3. 素早い絵めくり（止め区間スキップ対称動作: B(3) → A(0) → B(3) → C(5) → B(3)）
    expect(findAdjacentDrawingFrameIndex(state.frames, 3, "before", true)).toBe(0);
    expect(findAdjacentDrawingFrameIndex(state.frames, 0, "after", true)).toBe(3);
    expect(findAdjacentDrawingFrameIndex(state.frames, 3, "after", true)).toBe(5);
    expect(findAdjacentDrawingFrameIndex(state.frames, 5, "before", true)).toBe(3);

    onionSkinActions.stepDistinctDrawing("before", projectId);
    expect(resolveProjectOnionSkin(getOnionSkinState(), projectId).currentFrameIndex).toBe(0);
    onionSkinActions.stepDistinctDrawing("after", projectId);
    expect(resolveProjectOnionSkin(getOnionSkinState(), projectId).currentFrameIndex).toBe(3);

    // 4. オニオンスキン ON のまま現在絵 B に描き込んでも、絵 A・絵 C の実画素は 1px も変わらない
    const drawingABefore = renderSingleDrawingBuffer(
      160,
      120,
      resolveProjectOnionSkin(getOnionSkinState(), projectId).drawings.drawing_a,
      { baseRgba: createWhiteBuffer(160, 120).data },
    );
    const drawingCBefore = renderSingleDrawingBuffer(
      160,
      120,
      resolveProjectOnionSkin(getOnionSkinState(), projectId).drawings.drawing_c,
      { baseRgba: createWhiteBuffer(160, 120).data },
    );

    onionSkinActions.appendStrokeToCurrentDrawing(
      [
        { x: 0.4, y: 0.5, pressure: 0.85 },
        { x: 0.6, y: 0.5, pressure: 0.85 },
      ],
      projectId,
      { colorHex: "#DC2626", baseWidthPx: 6, stabilization: 0 },
    );

    const afterDrawState = resolveProjectOnionSkin(getOnionSkinState(), projectId);
    expect(afterDrawState.drawings.drawing_b.strokes.length).toBe(1);
    expect(afterDrawState.drawings.drawing_a.strokes.length).toBe(0);
    expect(afterDrawState.drawings.drawing_c.strokes.length).toBe(0);

    const drawingAAfter = renderSingleDrawingBuffer(160, 120, afterDrawState.drawings.drawing_a, {
      baseRgba: createWhiteBuffer(160, 120).data,
    });
    const drawingCAfter = renderSingleDrawingBuffer(160, 120, afterDrawState.drawings.drawing_c, {
      baseRgba: createWhiteBuffer(160, 120).data,
    });
    expect(Buffer.compare(Buffer.from(drawingAAfter.data), Buffer.from(drawingABefore.data))).toBe(
      0,
    );
    expect(Buffer.compare(Buffer.from(drawingCAfter.data), Buffer.from(drawingCBefore.data))).toBe(
      0,
    );

    // 絵 B には赤修正ストロークがしっかり反映されている
    const drawingBAfter = renderSingleDrawingBuffer(160, 120, afterDrawState.drawings.drawing_b, {
      baseRgba: createWhiteBuffer(160, 120).data,
    });
    const pxRedOnB = getPixel(drawingBAfter, Math.round(0.58 * 159), Math.round(0.5 * 119));
    expect(pxRedOnB[0]).toBeGreaterThan(180);
    expect(pxRedOnB[1]).toBeLessThan(80);
  });

  it("シナリオ 2（クローズ条件 2）: 筆圧に応じた線幅変化と手ブレ補正が保存・再読込後も保持され、元の絵と修正後を切り替え比較できる", () => {
    const memoryStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });

    const projectId = "proj_onion_494_s2";
    const initialState = buildThreeDrawingTurnaroundState();
    onionSkinActions.replaceProjectState(initialState, projectId, false);

    // 修正前の元絵 B 実画素をスナップショット
    const originalDrawingBBuf = renderSingleDrawingBuffer(
      200,
      120,
      initialState.drawings.drawing_b,
      { baseRgba: createWhiteBuffer(200, 120).data },
    );

    // 1. 筆圧 0.2（左）→ 1.0（右）の水平ストロークを描画し、線幅変化を実画素で計測
    const pressureRampPoints: PressureStrokePoint[] = [];
    for (let i = 0; i <= 20; i += 1) {
      const t = i / 20;
      pressureRampPoints.push({
        x: 0.15 + t * 0.7,
        y: 0.3,
        pressure: t < 0.45 ? 0.2 : t > 0.55 ? 1.0 : 0.2 + ((t - 0.45) / 0.1) * 0.8,
      });
    }
    onionSkinActions.appendStrokeToCurrentDrawing(pressureRampPoints, projectId, {
      colorHex: "#111827",
      baseWidthPx: 14,
      stabilization: 20,
      pressureSensitivity: true,
      minWidthRatio: 0.2,
    });

    // 2. 小刻みにジグザグ揺れた入力へ手ブレ補正 75% を適用し、揺れ低減を定量計測
    const zigzagPoints: PressureStrokePoint[] = [];
    for (let i = 0; i <= 24; i += 1) {
      const t = i / 24;
      const wobble = i === 0 || i === 24 ? 0 : (i % 2 === 0 ? 1 : -1) * 0.035;
      zigzagPoints.push({
        x: 0.15 + t * 0.7,
        y: 0.72 + wobble,
        pressure: 0.75,
      });
    }
    const unsmoothed = smoothPressureStroke(zigzagPoints, 0);
    const stabilized = smoothPressureStroke(zigzagPoints, 75);
    const rawJitter = measureStrokeJitter(unsmoothed);
    const smoothedJitter = measureStrokeJitter(stabilized);

    expect(smoothedJitter.meanDeviation).toBeLessThan(rawJitter.meanDeviation * 0.35);
    expect(smoothedJitter.meanTurningAngle).toBeLessThan(rawJitter.meanTurningAngle * 0.45);

    onionSkinActions.appendStrokeToCurrentDrawing(zigzagPoints, projectId, {
      colorHex: "#1D4ED8",
      baseWidthPx: 6,
      stabilization: 75,
      pressureSensitivity: true,
    });

    // 修正後の実画素で筆圧線幅差を計測（左 x=45 弱筆圧 vs 右 x=155 強筆圧）
    const beforeReloadState = resolveProjectOnionSkin(getOnionSkinState(), projectId);
    const revisedBeforeReload = renderSingleDrawingBuffer(
      200,
      120,
      beforeReloadState.drawings.drawing_b,
      { baseRgba: createWhiteBuffer(200, 120).data },
    );
    const thinWidthPx = measureVerticalInkThickness(
      {
        width: 200,
        height: 60,
        data: revisedBeforeReload.data.subarray(0, 200 * 60 * 4),
      },
      45,
    );
    const thickWidthPx = measureVerticalInkThickness(
      {
        width: 200,
        height: 60,
        data: revisedBeforeReload.data.subarray(0, 200 * 60 * 4),
      },
      155,
    );
    expect(thinWidthPx).toBeGreaterThanOrEqual(2);
    expect(thickWidthPx).toBeGreaterThanOrEqual(thinWidthPx * 2);

    // 3. 保存 → ストア完全初期化 → 再読込（ハイドレート）後も筆圧・線補正結果と元絵比較が維持される
    expect(memoryStorage.getItem(PHOTO_ONION_SKIN_STORAGE_KEY)).toBeTruthy();
    onionSkinActions.setShowOriginalComparison(true, projectId);
    onionSkinActions.resetAllForTest(false);
    expect(
      resolveProjectOnionSkin(getOnionSkinState(), projectId).drawings.drawing_b.strokes,
    ).toEqual([]);

    onionSkinActions.hydrateFromStorage();
    const reloadedState = resolveProjectOnionSkin(getOnionSkinState(), projectId);
    expect(reloadedState.showOriginalComparison).toBe(true);
    expect(reloadedState.drawings.drawing_b.strokes.length).toBe(2);
    expect(reloadedState.drawings.drawing_b.strokes[1]?.stabilization).toBe(75);
    const reloadedJitter = measureStrokeJitter(
      reloadedState.drawings.drawing_b.strokes[1].smoothedPoints,
    );
    expect(reloadedJitter.meanDeviation).toBeLessThan(rawJitter.meanDeviation * 0.35);

    // 4. 「元の絵を表示（修正前比較）」トグル ON で元絵とビット同一、OFF で修正後の筆圧・線補正画素が完全再現される
    const compareOriginalPreview = renderOnionSkinPreviewFrame(
      createWhiteBuffer(200, 120),
      reloadedState,
    );
    expect(
      Buffer.compare(
        Buffer.from(compareOriginalPreview.data),
        Buffer.from(originalDrawingBBuf.data),
      ),
    ).toBe(0);

    onionSkinActions.setShowOriginalComparison(false, projectId);
    const afterToggleState = resolveProjectOnionSkin(getOnionSkinState(), projectId);
    const revisedAfterReload = renderSingleDrawingBuffer(
      200,
      120,
      afterToggleState.drawings.drawing_b,
      { baseRgba: createWhiteBuffer(200, 120).data },
    );
    expect(
      Buffer.compare(Buffer.from(revisedAfterReload.data), Buffer.from(revisedBeforeReload.data)),
    ).toBe(0);

    // 5. Undo / Redo で直前ストロークの取り消しとやり直しができる
    onionSkinActions.appendStrokeToCurrentDrawing(
      [
        { x: 0.2, y: 0.9, pressure: 0.8 },
        { x: 0.4, y: 0.9, pressure: 0.8 },
      ],
      projectId,
    );
    expect(
      resolveProjectOnionSkin(getOnionSkinState(), projectId).drawings.drawing_b.strokes.length,
    ).toBe(3);
    expect(onionSkinActions.undo(projectId)).toBe(true);
    expect(
      resolveProjectOnionSkin(getOnionSkinState(), projectId).drawings.drawing_b.strokes.length,
    ).toBe(2);
    expect(onionSkinActions.redo(projectId)).toBe(true);
    expect(
      resolveProjectOnionSkin(getOnionSkinState(), projectId).drawings.drawing_b.strokes.length,
    ).toBe(3);
  });

  it("シナリオ 3（クローズ条件 3）: オニオンスキン表示 ON のまま各コマを書き出しても、前後の透過参照絵が 0 ピクセルで採用した絵だけが映る", async () => {
    const projectId = "proj_onion_494_s3";
    const project = await createMinimalPhotoProject(projectId);
    const state = buildThreeDrawingTurnaroundState();
    onionSkinActions.replaceProjectState(state, projectId, false);
    // 現在絵 B に修正ストロークを追加（オニオンスキンは ON のまま）
    onionSkinActions.appendStrokeToCurrentDrawing(
      [
        { x: 0.45, y: 0.5, pressure: 0.9 },
        { x: 0.55, y: 0.5, pressure: 0.9 },
      ],
      projectId,
      { colorHex: "#111827", baseWidthPx: 6, stabilization: 0 },
    );

    const activeState = resolveProjectOnionSkin(getOnionSkinState(), projectId);
    expect(activeState.config.enabled).toBe(true);

    const isBlueOnionTint = (r: number, _g: number, b: number) => b - r > 35 && b > 140;
    const isGreenOnionTint = (r: number, g: number, _b: number) => g - r > 35 && g > 140;
    const isDarkInk = (r: number, g: number, b: number) => (r + g + b) / 3 < 90;

    // 1. まずライブプレビュー（includeOnionSkinOverlay: true）では前後の青・緑オニオンスキンが確実に映っていることを確認
    const previewHarness = createPixelCanvasHarness(160, 120);
    renderPhotoProToCanvas(previewHarness.canvas, project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      onionSkin: activeState,
      includeOnionSkinOverlay: true,
      strokes: [],
    });
    const previewBlueCount = countPixelsInRegion(
      previewHarness.buffer,
      15,
      20,
      48,
      100,
      isBlueOnionTint,
    );
    const previewGreenCount = countPixelsInRegion(
      previewHarness.buffer,
      110,
      20,
      145,
      100,
      isGreenOnionTint,
    );
    expect(previewBlueCount).toBeGreaterThan(150);
    expect(previewGreenCount).toBeGreaterThan(150);

    // 2. 共通レンダラの既定／書き出し経路（includeOnionSkinOverlay 未指定・false）で現在コマ（絵 B）を書き出し
    const exportFrameBHarness = createPixelCanvasHarness(160, 120);
    renderPhotoProToCanvas(exportFrameBHarness.canvas, project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      onionSkin: activeState,
      strokes: [],
    });
    // 前後オニオンスキンの青・緑ピクセルは画面全域で厳密に 0 ピクセル！
    expect(countPixelsInRegion(exportFrameBHarness.buffer, 0, 0, 159, 119, isBlueOnionTint)).toBe(
      0,
    );
    expect(countPixelsInRegion(exportFrameBHarness.buffer, 0, 0, 159, 119, isGreenOnionTint)).toBe(
      0,
    );
    // 絵 A（左領域）・絵 C（右領域）のインクも 0 ピクセル、採用した絵 B（中央）のみが描画されている
    expect(countPixelsInRegion(exportFrameBHarness.buffer, 15, 20, 48, 100, isDarkInk)).toBe(0);
    expect(countPixelsInRegion(exportFrameBHarness.buffer, 110, 20, 145, 100, isDarkInk)).toBe(0);
    expect(
      countPixelsInRegion(exportFrameBHarness.buffer, 65, 20, 95, 100, isDarkInk),
    ).toBeGreaterThan(200);

    // 3. exportOnionSkinFramePixels でコマ 0（絵 A）・コマ 3（絵 B）・コマ 5（絵 C）をそれぞれ書き出し検証
    const basePaper = createWhiteBuffer(160, 120);
    const exportedA = exportOnionSkinFramePixels(basePaper, activeState, 0);
    const exportedB = exportOnionSkinFramePixels(basePaper, activeState, 3);
    const exportedC = exportOnionSkinFramePixels(basePaper, activeState, 5);

    // 各コマとも青・緑のオニオンスキン参照色は厳密に 0 ピクセル
    for (const exp of [exportedA, exportedB, exportedC]) {
      expect(countPixelsInRegion(exp, 0, 0, 159, 119, isBlueOnionTint)).toBe(0);
      expect(countPixelsInRegion(exp, 0, 0, 159, 119, isGreenOnionTint)).toBe(0);
    }

    // コマ 0 は絵 A（左）だけ、コマ 3 は絵 B（中央）だけ、コマ 5 は絵 C（右）だけ
    expect(countPixelsInRegion(exportedA, 15, 20, 48, 100, isDarkInk)).toBeGreaterThan(200);
    expect(countPixelsInRegion(exportedA, 65, 20, 95, 100, isDarkInk)).toBe(0);
    expect(countPixelsInRegion(exportedA, 110, 20, 145, 100, isDarkInk)).toBe(0);

    expect(countPixelsInRegion(exportedB, 15, 20, 48, 100, isDarkInk)).toBe(0);
    expect(countPixelsInRegion(exportedB, 65, 20, 95, 100, isDarkInk)).toBeGreaterThan(200);
    expect(countPixelsInRegion(exportedB, 110, 20, 145, 100, isDarkInk)).toBe(0);

    expect(countPixelsInRegion(exportedC, 15, 20, 48, 100, isDarkInk)).toBe(0);
    expect(countPixelsInRegion(exportedC, 65, 20, 95, 100, isDarkInk)).toBe(0);
    expect(countPixelsInRegion(exportedC, 110, 20, 145, 100, isDarkInk)).toBeGreaterThan(200);

    // 4. UI 統合スモーク検証: OnionSkinPanel & PhotoInspector に日本語 UI と書き出し除外表示が揃っている
    const panelHtml = renderToStaticMarkup(createElement(OnionSkinPanel, { projectId }));
    expect(panelHtml).toContain("onion-skin-panel");
    expect(panelHtml).toContain("プレビュー専用表示（書き出し時は前後の参照絵を自動除外）");
    expect(panelHtml).toContain("同じ絵の止め区間を飛ばす");
    expect(panelHtml).toContain("手ブレ補正（線補正）");
    expect(panelHtml).toContain("元の絵 / 修正後を切り替え比較");

    const mockStudio = {
      clientMode: "browser",
      project,
      selectedLayerId: project.layers[0]?.id ?? null,
      loadedImages: new Map(),
      errorMessage: null,
      busy: false,
    } as unknown as StudioStateController;

    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: mockStudio,
        initialOnionSkinOpen: true,
      }),
    );
    expect(inspectorHtml).toContain("オニオンスキン・連番作画");
    expect(inspectorHtml).toContain("onion-skin-enabled-toggle");
  });
});
