import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  assetLibraryActions,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
  getAssetLibraryState,
  SharedAssetLibraryModal,
} from "../features/library";
import {
  buildAssetLibraryHandoffFromScene3D,
  computeMeshDiagnostics,
  FOUR_VIEW_SPECS,
  LOOK_DEV_SHADING_MODES,
  type LookDevShadingMode,
  renderFourViewContactSheet,
} from "../features/scene3d/lookDevEngine";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import { createCubeMesh, type Mesh3D, parseObjMesh } from "../features/scene3d/scene3dMath";
import { buildScene3DRenderPlan, renderScene3DToCanvas } from "../features/scene3d/scene3dRenderer";
import {
  evaluateScene3DAtTime,
  exportScene3DStateSnapshot,
  getScene3DState,
  hydrateScene3DStateSnapshot,
  scene3dActions,
} from "../features/scene3d/scene3dStore";

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface ClipBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface RasterState {
  tx: number;
  ty: number;
  clip: ClipBox;
}

/**
 * Node 上の Vitest で実際の RGBA ピクセルバッファへポリゴン塗りつぶし・線分描画を行う軽量ソフトウェア Canvas2D。
 * シェーディング4モードの視覚差異および4面図各象限のピクセルハッシュ差異を厳密検証する。
 */
class SoftwareCanvasSurface {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly ctx: CanvasRenderingContext2D;

  private tx = 0;
  private ty = 0;
  private clip: ClipBox;
  private stack: RasterState[] = [];
  private path: Array<{ x: number; y: number }> = [];
  private pendingRect: { x: number; y: number; w: number; h: number } | null = null;
  private fillStyleVal: unknown = "#000000";
  private strokeStyleVal: unknown = "#ffffff";
  private lineWidthVal = 1;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.clip = { x0: 0, y0: 0, x1: width, y1: height };

    const makeGradient = () => {
      const stops: string[] = [];
      return {
        stops,
        addColorStop: (_offset: number, color: string) => {
          stops.push(color);
        },
      };
    };

    const self = this;
    this.ctx = {
      save: () => {
        self.stack.push({ tx: self.tx, ty: self.ty, clip: { ...self.clip } });
      },
      restore: () => {
        const prev = self.stack.pop();
        if (prev) {
          self.tx = prev.tx;
          self.ty = prev.ty;
          self.clip = prev.clip;
        }
      },
      translate: (dx: number, dy: number) => {
        self.tx += dx;
        self.ty += dy;
      },
      scale: () => {},
      clearRect: (x: number, y: number, w: number, h: number) => {
        self.fillRectRgba(x, y, w, h, { r: 0, g: 0, b: 0, a: 0 }, true);
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        const rgba = self.parseColor(self.fillStyleVal);
        self.fillRectRgba(x, y, w, h, rgba, false);
      },
      strokeRect: (x: number, y: number, w: number, h: number) => {
        const rgba = self.parseColor(self.strokeStyleVal);
        self.drawLine(x, y, x + w, y, rgba);
        self.drawLine(x + w, y, x + w, y + h, rgba);
        self.drawLine(x + w, y + h, x, y + h, rgba);
        self.drawLine(x, y + h, x, y, rgba);
      },
      rect: (x: number, y: number, w: number, h: number) => {
        self.pendingRect = { x, y, w, h };
      },
      clip: () => {
        if (self.pendingRect) {
          const rx0 = Math.floor(self.tx + self.pendingRect.x);
          const ry0 = Math.floor(self.ty + self.pendingRect.y);
          const rx1 = Math.ceil(self.tx + self.pendingRect.x + self.pendingRect.w);
          const ry1 = Math.ceil(self.ty + self.pendingRect.y + self.pendingRect.h);
          self.clip = {
            x0: Math.max(self.clip.x0, rx0),
            y0: Math.max(self.clip.y0, ry0),
            x1: Math.min(self.clip.x1, rx1),
            y1: Math.min(self.clip.y1, ry1),
          };
          self.pendingRect = null;
        }
      },
      createLinearGradient: () => makeGradient(),
      createRadialGradient: () => makeGradient(),
      beginPath: () => {
        self.path = [];
        self.pendingRect = null;
      },
      moveTo: (x: number, y: number) => {
        self.path = [{ x, y }];
      },
      lineTo: (x: number, y: number) => {
        self.path.push({ x, y });
      },
      closePath: () => {},
      arc: () => {},
      fill: () => {
        if (self.path.length < 3) return;
        const rgba = self.parseColor(self.fillStyleVal);
        const p0 = self.path[0];
        for (let i = 1; i + 1 < self.path.length; i += 1) {
          self.fillTriangle(p0, self.path[i], self.path[i + 1], rgba);
        }
      },
      stroke: () => {
        if (self.path.length < 2) return;
        const rgba = self.parseColor(self.strokeStyleVal);
        for (let i = 0; i + 1 < self.path.length; i += 1) {
          self.drawLine(
            self.path[i].x,
            self.path[i].y,
            self.path[i + 1].x,
            self.path[i + 1].y,
            rgba,
          );
        }
        if (self.path.length >= 3) {
          const last = self.path[self.path.length - 1];
          self.drawLine(last.x, last.y, self.path[0].x, self.path[0].y, rgba);
        }
      },
      fillText: () => {},
      get fillStyle() {
        return self.fillStyleVal;
      },
      set fillStyle(val: unknown) {
        self.fillStyleVal = val;
      },
      get strokeStyle() {
        return self.strokeStyleVal;
      },
      set strokeStyle(val: unknown) {
        self.strokeStyleVal = val;
      },
      get lineWidth() {
        return self.lineWidthVal;
      },
      set lineWidth(val: number) {
        self.lineWidthVal = val;
      },
      lineJoin: "round",
      font: "",
      textAlign: "left",
      textBaseline: "middle",
      shadowColor: "",
      shadowBlur: 0,
    } as unknown as CanvasRenderingContext2D;
  }

  private parseColor(raw: unknown): RgbaColor {
    if (raw && typeof raw === "object" && "stops" in raw) {
      const stops = (raw as { stops: string[] }).stops;
      return this.parseColor(stops[0] ?? "#1a1d24");
    }
    if (typeof raw !== "string") {
      return { r: 20, g: 22, b: 28, a: 1 };
    }
    const str = raw.trim();
    if (str.startsWith("#")) {
      const hex = str.slice(1);
      if (hex.length === 6) {
        return {
          r: Number.parseInt(hex.slice(0, 2), 16) || 0,
          g: Number.parseInt(hex.slice(2, 4), 16) || 0,
          b: Number.parseInt(hex.slice(4, 6), 16) || 0,
          a: 1,
        };
      }
    }
    const m =
      /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(str);
    if (m) {
      return {
        r: Math.max(0, Math.min(255, Math.round(Number(m[1])))),
        g: Math.max(0, Math.min(255, Math.round(Number(m[2])))),
        b: Math.max(0, Math.min(255, Math.round(Number(m[3])))),
        a: m[4] !== undefined ? Math.max(0, Math.min(1, Number(m[4]))) : 1,
      };
    }
    return { r: 30, g: 34, b: 42, a: 1 };
  }

  private plot(px: number, py: number, color: RgbaColor, overwrite = false): void {
    if (px < this.clip.x0 || px >= this.clip.x1 || py < this.clip.y0 || py >= this.clip.y1) {
      return;
    }
    const idx = (py * this.width + px) * 4;
    if (overwrite || color.a >= 0.995) {
      this.pixels[idx] = color.r;
      this.pixels[idx + 1] = color.g;
      this.pixels[idx + 2] = color.b;
      this.pixels[idx + 3] = Math.round(color.a * 255);
      return;
    }
    const alpha = color.a;
    const inv = 1 - alpha;
    this.pixels[idx] = Math.round(color.r * alpha + this.pixels[idx] * inv);
    this.pixels[idx + 1] = Math.round(color.g * alpha + this.pixels[idx + 1] * inv);
    this.pixels[idx + 2] = Math.round(color.b * alpha + this.pixels[idx + 2] * inv);
    this.pixels[idx + 3] = 255;
  }

  private fillRectRgba(
    x: number,
    y: number,
    w: number,
    h: number,
    color: RgbaColor,
    overwrite: boolean,
  ): void {
    const x0 = Math.max(this.clip.x0, Math.floor(this.tx + x));
    const y0 = Math.max(this.clip.y0, Math.floor(this.ty + y));
    const x1 = Math.min(this.clip.x1, Math.ceil(this.tx + x + w));
    const y1 = Math.min(this.clip.y1, Math.ceil(this.ty + y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        this.plot(px, py, color, overwrite);
      }
    }
  }

  private fillTriangle(
    p0: { x: number; y: number },
    p1: { x: number; y: number },
    p2: { x: number; y: number },
    color: RgbaColor,
  ): void {
    const ax = p0.x + this.tx;
    const ay = p0.y + this.ty;
    const bx = p1.x + this.tx;
    const by = p1.y + this.ty;
    const cx = p2.x + this.tx;
    const cy = p2.y + this.ty;

    const minX = Math.max(this.clip.x0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(this.clip.x1 - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(this.clip.y0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(this.clip.y1 - 1, Math.ceil(Math.max(ay, by, cy)));

    const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(denom) < 1e-4) return;

    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const w0 = ((by - cy) * (px + 0.5 - cx) + (cx - bx) * (py + 0.5 - cy)) / denom;
        const w1 = ((cy - ay) * (px + 0.5 - cx) + (ax - cx) * (py + 0.5 - cy)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
          this.plot(px, py, color);
        }
      }
    }
  }

  private drawLine(x0: number, y0: number, x1: number, y1: number, color: RgbaColor): void {
    let ix0 = Math.round(x0 + this.tx);
    let iy0 = Math.round(y0 + this.ty);
    const ix1 = Math.round(x1 + this.tx);
    const iy1 = Math.round(y1 + this.ty);
    const dx = Math.abs(ix1 - ix0);
    const dy = Math.abs(iy1 - iy0);
    const sx = ix0 < ix1 ? 1 : -1;
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx - dy;

    const maxSteps = dx + dy + 2;
    for (let step = 0; step < maxSteps; step += 1) {
      this.plot(ix0, iy0, color);
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = err * 2;
      if (e2 > -dy) {
        err -= dy;
        ix0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        iy0 += sy;
      }
    }
  }

  hashRegion(x = 0, y = 0, w = this.width, h = this.height): string {
    let hash = 0x811c9dc5;
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const idx = (py * this.width + px) * 4;
        for (let c = 0; c < 4; c += 1) {
          hash ^= this.pixels[idx + c];
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
      }
    }
    return hash.toString(16).padStart(8, "0");
  }
}

describe("Issue #449 利用者シナリオ: 3Dスタジオ Look-Dev 検品・造形診断・4面図PNG書き出し・共有ライブラリー1クリック登録", () => {
  beforeEach(() => {
    scene3dActions.reset();
    assetLibraryActions.resetStore(
      createBrowserAssetLibraryClient({ initialEntries: createSeedLibraryEntries() }),
    );
  });

  afterEach(() => {
    scene3dActions.reset();
    assetLibraryActions.resetStore();
  });

  it("シナリオ 1: メッシュ診断が頂点数・三角形数・W×H×D境界寸法・正規化寸法比・法線/UV有無・縮退面と裏面反転を正確に検知する", () => {
    // 1. 既知サイズ (W=4, H=2, D=1) の正常な OBJ メッシュ（vn・vt 付き）
    const objWithNormalsAndUvs = [
      "o product_chassis",
      "v -2 -1 -0.5",
      "v  2 -1 -0.5",
      "v  2  1 -0.5",
      "v -2  1 -0.5",
      "v -2 -1  0.5",
      "v  2 -1  0.5",
      "v  2  1  0.5",
      "v -2  1  0.5",
      "vn 0 0 1",
      "vt 0.5 0.5",
      "f 5/1/1 6/1/1 7/1/1 8/1/1",
      "f 2/1/1 1/1/1 4/1/1 3/1/1",
      "f 6/1/1 2/1/1 3/1/1 7/1/1",
      "f 1/1/1 5/1/1 8/1/1 4/1/1",
      "f 8/1/1 7/1/1 3/1/1 4/1/1",
      "f 1/1/1 2/1/1 6/1/1 5/1/1",
    ].join("\n");

    const parsed = parseObjMesh(objWithNormalsAndUvs, "product_chassis");
    const diag = computeMeshDiagnostics(parsed);
    expect(diag.vertexCount).toBe(8);
    expect(diag.triangleCount).toBe(12);
    expect(diag.width).toBeCloseTo(4, 3);
    expect(diag.height).toBeCloseTo(2, 3);
    expect(diag.depth).toBeCloseTo(1, 3);
    expect(diag.aspectRatioLabel).toBe("4.0 : 2.0 : 1.0");
    expect(diag.hasNormals).toBe(true);
    expect(diag.hasUvs).toBe(true);
    expect(diag.degenerateTriangleCount).toBe(0);
    expect(diag.health).toBe("ok");
    expect(diag.windingSummaryJa).toContain("良好");

    // 2. 縮退三角形（同一点参照・面積ゼロの一直線三角形）を 2 件含むメッシュ
    const cubeWithDegenerate: Mesh3D = {
      ...createCubeMesh(2.0),
      triangles: [
        ...createCubeMesh(2.0).triangles,
        [0, 0, 1] as const, // 重複頂点による縮退面
        [0, 1, 0] as const, // ゼロ面積の縮退面
      ],
    };
    const degDiag = computeMeshDiagnostics(cubeWithDegenerate);
    expect(degDiag.vertexCount).toBe(cubeWithDegenerate.vertices.length);
    expect(degDiag.triangleCount).toBe(cubeWithDegenerate.triangles.length);
    expect(degDiag.degenerateTriangleCount).toBe(2);
    expect(degDiag.health).toBe("warning");
    expect(degDiag.windingSummaryJa).toContain("縮退面 2 件");

    // 3. すべての三角形が裏返っている（巻き順反転）立方体 → 裏面反転警告が出る
    const validCube = createCubeMesh(2.0);
    const invertedCube: Mesh3D = {
      name: "inverted_cube",
      vertices: validCube.vertices,
      triangles: validCube.triangles.map(([a, b, c]) => [a, c, b] as const),
    };
    const invDiag = computeMeshDiagnostics(invertedCube);
    expect(invDiag.degenerateTriangleCount).toBe(0);
    expect(invDiag.health).toBe("warning");
    expect(invDiag.windingSummaryJa).toContain("裏面反転");

    // 4. 1面だけ裏返った立方体 → 有向エッジ矛盾で部分的裏返りを検知する
    const oneFlippedCube: Mesh3D = {
      name: "one_flipped_cube",
      vertices: validCube.vertices,
      triangles: validCube.triangles.map((tri, idx) =>
        idx === 0 ? ([tri[0], tri[2], tri[1]] as const) : tri,
      ),
    };
    const partialDiag = computeMeshDiagnostics(oneFlippedCube);
    expect(partialDiag.health).toBe("warning");
    expect(partialDiag.windingSummaryJa).toContain("一部に裏返り面");

    // 5. 複数パーツから成る初期 3D 立体文字 (SHITATEYA) は誤警告せず造形良好と判定される
    const titleObj = getScene3DState().objects.find((o) => o.kind === "text3d");
    expect(titleObj).toBeDefined();
    if (titleObj) {
      const titleDiag = computeMeshDiagnostics(titleObj.mesh);
      expect(titleDiag.degenerateTriangleCount).toBe(0);
      expect(titleDiag.health).toBe("ok");
      expect(titleDiag.windingSummaryJa).toContain("良好");
    }
  });

  it("シナリオ 2: 4 種の Look-Dev シェーディングモード（通常質感 / クレイ / ワイヤー / 法線）がすべて異なる実ピクセルフレームを描画し、法線モードで裏返り面を警告表示する", () => {
    expect(LOOK_DEV_SHADING_MODES.map((m) => m.id)).toEqual([
      "pbr",
      "clay",
      "wireframe",
      "normals",
    ]);

    const modes: readonly LookDevShadingMode[] = ["pbr", "clay", "wireframe", "normals"];
    const frameHashes = new Map<LookDevShadingMode, string>();

    for (const mode of modes) {
      scene3dActions.setShadingMode(mode);
      const st = getScene3DState();
      expect(st.shadingMode).toBe(mode);
      expect(st.showWireframe).toBe(mode === "wireframe");

      const frame = evaluateScene3DAtTime(st);
      const surface = new SoftwareCanvasSurface(320, 180);
      const plan = renderScene3DToCanvas(surface.ctx, {
        width: 320,
        height: 180,
        camera: frame.camera,
        lighting: frame.lighting,
        lightingRigId: frame.lightingRigId,
        objects: frame.renderObjects,
        environment: frame.environment,
        renderTarget: "viewport",
        showGrid: true,
        showGizmo: true,
        shadingMode: mode,
      });

      expect(plan.stats.drawnTriangles).toBeGreaterThan(20);
      frameHashes.set(mode, surface.hashRegion());
    }

    // 4 モードすべての実ピクセルハッシュが互いに異なる（全6ペアで完全一致なし）
    const uniqueHashes = new Set(frameHashes.values());
    expect(uniqueHashes.size).toBe(4);

    // 裏返った面を持つメッシュを法線モードで描画すると、カリングされず鮮赤の警告色で描画される
    const baseCube = createCubeMesh(1.8);
    const flippedCube: Mesh3D = {
      name: "flipped_test",
      vertices: baseCube.vertices,
      triangles: baseCube.triangles.map(([a, b, c]) => [a, c, b] as const),
    };
    const st = getScene3DState();
    const normalPlan = buildScene3DRenderPlan({
      width: 320,
      height: 180,
      camera: st.camera,
      lighting: st.lighting,
      shadingMode: "normals",
      objects: [
        {
          id: "flipped-1",
          name: "裏返り検証キューブ",
          kind: "primitive",
          visible: true,
          selected: true,
          mesh: flippedCube,
          transform: {
            position: { x: 0, y: 0.9, z: 0 },
            rotationDeg: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          material: {
            baseColorHex: "#ffffff",
            metallic: 0.1,
            roughness: 0.5,
            opacity: 1,
            emissiveHex: "#000000",
            emissiveIntensity: 0,
            wireframe: false,
            doubleSided: false,
          },
        },
      ],
    });
    const backfaceTris = normalPlan.triangles.filter((t) => t.isBackface);
    expect(backfaceTris.length).toBeGreaterThan(0);
    expect(
      backfaceTris.every(
        (t) => t.shadedRgb !== undefined && t.shadedRgb.r >= 210 && t.shadedRgb.g <= 80,
      ),
    ).toBe(true);

    // スナップショットの保存・復元でも shadingMode が保持される
    scene3dActions.setShadingMode("clay");
    const snap = exportScene3DStateSnapshot(getScene3DState());
    expect(snap.shadingMode).toBe("clay");
    const hydrated = hydrateScene3DStateSnapshot(snap);
    expect(hydrated.shadingMode).toBe("clay");
  });

  it("シナリオ 3: 4面図 PNG レンダラーが正面・右側面・上面・斜め確認の4視点を実ピクセルで描き分け、選択中のシェーディングモードを反映する", () => {
    expect(FOUR_VIEW_SPECS.map((s) => s.id)).toEqual(["front", "side", "top", "perspective"]);

    // 非対称な 3D オブジェクト配置（初期 SHITATEYA テキスト + 回転したステージ立方体）で 4 面図を描画
    scene3dActions.setShadingMode("clay");
    const claySurface = new SoftwareCanvasSurface(640, 360);
    const claySheet = renderFourViewContactSheet(getScene3DState(), 640, 360, {
      ctx: claySurface.ctx,
    });

    expect(claySheet.width).toBe(640);
    expect(claySheet.height).toBe(360);
    expect(claySheet.shadingMode).toBe("clay");
    expect(claySheet.fileName).toMatch(/_4view_sheet\.png$/);
    expect(claySheet.quadrants).toHaveLength(4);
    expect(claySheet.quadrants.map((q) => [q.id, q.yawDeg, q.pitchDeg])).toEqual([
      ["front", 0, 0],
      ["side", 90, 0],
      ["top", 0, 85],
      ["perspective", 35, 22],
    ]);

    // 4 象限それぞれが実ピクセルを描画し、正面 != 右側面 != 上面 != 斜め確認 の 4 つの異なるピクセルハッシュを持つ
    const quadrantHashes = claySheet.quadrants.map((q) => {
      expect(q.plan.stats.drawnTriangles).toBeGreaterThan(10);
      return claySurface.hashRegion(q.rect.x, q.rect.y, q.rect.width, q.rect.height);
    });
    expect(new Set(quadrantHashes).size).toBe(4);

    // 通常質感モード vs クレイモード vs 法線モードで 4 面図全体の描画結果が確実に変わる
    scene3dActions.setShadingMode("normals");
    const normalSurface = new SoftwareCanvasSurface(640, 360);
    const normalSheet = renderFourViewContactSheet(getScene3DState(), 640, 360, {
      ctx: normalSurface.ctx,
    });
    expect(normalSheet.shadingMode).toBe("normals");
    expect(normalSurface.hashRegion()).not.toBe(claySurface.hashRegion());
  });

  it("シナリオ 4: 選択中の 3D モデルをワンクリックで共有素材ライブラリー登録フォームへ引き継ぐと、種別 model3d・タイトル・ソースパス・造形品質メモが自動入力される", async () => {
    const sampleObj = [
      "o studio_speaker_v2",
      "v -1 -1 -0.6",
      "v  1 -1 -0.6",
      "v  1  1 -0.6",
      "v -1  1 -0.6",
      "v -1 -1  0.6",
      "v  1 -1  0.6",
      "v  1  1  0.6",
      "v -1  1  0.6",
      "vn 0 0 1",
      "f 5//1 6//1 7//1 8//1",
      "f 2//1 1//1 4//1 3//1",
      "f 6//1 2//1 3//1 7//1",
      "f 1//1 5//1 8//1 4//1",
      "f 8//1 7//1 3//1 4//1",
      "f 1//1 2//1 6//1 5//1",
    ].join("\n");

    const imported = scene3dActions.importObjText(sampleObj, "studio_speaker_v2.obj");
    const handoff = buildAssetLibraryHandoffFromScene3D(getScene3DState(), imported.id);

    expect(handoff.kind).toBe("model3d");
    expect(handoff.title).toBe("studio_speaker_v2");
    expect(handoff.sourcePath).toBe("local://studio_speaker_v2.obj");
    expect(handoff.qualityNotes).toContain("頂点 8 / 三角形 12");
    expect(handoff.qualityNotes).toContain("寸法 W×H×D");
    expect(handoff.qualityNotes).toContain("法線・面の向き良好");

    // 3D スタジオパネルに「検品」タブがあり、検品タブ選択時に Look-Dev 検品 UI と 4面図/共有ライブラリー導線が表示される
    const defaultHtml = renderToStaticMarkup(createElement(Scene3DStudioPanel, {}));
    expect(defaultHtml).toContain('data-testid="scene3d-inspector-tab-inspect"');
    expect(defaultHtml).toContain("検品");

    const panelHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, { initialInspectorTab: "inspect" }),
    );
    expect(panelHtml).toContain('data-testid="scene3d-lookdev-panel"');
    expect(panelHtml).toContain('data-testid="scene3d-shading-pbr"');
    expect(panelHtml).toContain('data-testid="scene3d-shading-clay"');
    expect(panelHtml).toContain('data-testid="scene3d-shading-wireframe"');
    expect(panelHtml).toContain('data-testid="scene3d-shading-normals"');
    expect(panelHtml).toContain('data-testid="scene3d-mesh-diagnostics"');
    expect(panelHtml).toContain("4面図 PNG 書き出し");
    expect(panelHtml).toContain("共有ライブラリーへ登録");

    // 共有素材ライブラリーの登録フォームへ引き継ぎ → 初期描画時点で model3d・タイトル・品質メモが反映される
    assetLibraryActions.openRegisterFormWithPrefill({
      kind: handoff.kind,
      title: handoff.title,
      sourcePath: handoff.sourcePath,
      tagsText: handoff.tagsText,
      styleSummary: handoff.styleSummary,
      qualityNotes: handoff.qualityNotes,
      rating: 5,
    });
    expect(getAssetLibraryState().registerFormOpen).toBe(true);
    expect(getAssetLibraryState().pendingRegisterPrefill?.kind).toBe("model3d");

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "LookDevTestProject",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const mockStudio = {
      project,
      mediaPool: [],
    } as unknown as StudioStateController;

    const modalHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio: mockStudio,
        onClose: () => {},
      }),
    );
    expect(modalHtml).toContain('data-testid="asset-library-register-form"');
    expect(modalHtml).toContain('value="studio_speaker_v2"');
    expect(modalHtml).toContain('value="local://studio_speaker_v2.obj"');
    expect(modalHtml).toContain('<option value="model3d" selected="">3Dモデル</option>');
    expect(modalHtml).toContain("頂点 8 / 三角形 12");
  });
});
