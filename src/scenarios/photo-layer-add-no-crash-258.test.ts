import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import { executeAddShapeLayer, executeAddTextLayer } from "../features/photo/photoLayerCommands";
import {
  getPhotoProState,
  photoProActions,
  resolveEffectiveProject,
  resolveProjectMagicWandPreviewSample,
  subscribePhotoProState,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

interface MockStyleMap {
  [key: string]: string;
}

class MockNode {
  nodeType: number;
  nodeName: string;
  parentNode: MockNode | null = null;
  childNodes: MockNode[] = [];
  ownerDocument: MockDocument | null;
  protected _textContent = "";
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(nodeType: number, nodeName: string, ownerDocument: MockDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    return this._textContent;
  }

  set textContent(val: string) {
    this._textContent = val;
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MockNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): MockNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get previousSibling(): MockNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }

  appendChild<T extends MockNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MockNode>(child: T, refNode: MockNode | null): T {
    if (!refNode) {
      return this.appendChild(child);
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    const idx = this.childNodes.indexOf(refNode);
    child.parentNode = this;
    if (idx < 0) {
      this.childNodes.push(child);
    } else {
      this.childNodes.splice(idx, 0, child);
    }
    return child;
  }

  removeChild<T extends MockNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other: MockNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: { type: string; target?: unknown; currentTarget?: unknown }): boolean {
    const listeners = this.listeners.get(event.type);
    if (listeners) {
      for (const fn of [...listeners]) {
        fn(event);
      }
    }
    return true;
  }
}

class MockTextNode extends MockNode {
  private _data: string;

  constructor(data: string, ownerDocument: MockDocument | null) {
    super(3, "#text", ownerDocument);
    this._data = String(data);
    this.textContent = this._data;
  }

  get nodeValue(): string {
    return this._data;
  }

  set nodeValue(val: string) {
    this._data = String(val);
    this.textContent = this._data;
  }

  get data(): string {
    return this._data;
  }

  set data(val: string) {
    this._data = String(val);
    this.textContent = this._data;
  }
}

class MockCommentNode extends MockNode {
  data: string;

  constructor(data: string, ownerDocument: MockDocument | null) {
    super(8, "#comment", ownerDocument);
    this.data = String(data);
  }
}

class MockElement extends MockNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: MockStyleMap = {};
  value = "";
  checked = false;
  selected = false;
  defaultSelected = false;
  selectedIndex = 0;
  disabled = false;
  tabIndex = 0;
  isContentEditable = false;

  get options(): MockElement[] {
    return this.querySelectorAll((el) => el.tagName === "OPTION");
  }

  constructor(
    tagName: string,
    ownerDocument: MockDocument | null,
    namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    this.attributes.set("class", String(val));
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  set id(val: string) {
    this.attributes.set("id", String(val));
  }

  get textContent(): string {
    return this.collectText();
  }

  set textContent(val: string) {
    this.childNodes = [];
    if (val) {
      this.appendChild(new MockTextNode(val, this.ownerDocument));
    }
  }

  set innerHTML(val: string) {
    this.childNodes = [];
    if (val) {
      this.appendChild(new MockTextNode(val, this.ownerDocument));
    }
  }

  get innerHTML(): string {
    return this.collectText();
  }

  private collectText(): string {
    let out = "";
    for (const child of this.childNodes) {
      if (child instanceof MockTextNode) {
        out += child.data;
      } else if (child instanceof MockElement) {
        out += child.collectText();
      }
    }
    return out;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 960,
      bottom: 600,
      width: 960,
      height: 600,
      toJSON: () => ({}),
    } as DOMRect;
  }

  focus(): void {}
  blur(): void {}
  select(): void {}

  querySelectorAll(predicate: (el: MockElement) => boolean): MockElement[] {
    const matches: MockElement[] = [];
    const walk = (node: MockNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MockElement) {
          if (predicate(child)) matches.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return matches;
  }
}

class MockCanvasElement extends MockElement {
  width = 300;
  height = 150;

  constructor(ownerDocument: MockDocument | null) {
    super("canvas", ownerDocument);
  }

  getContext(_type: string): CanvasRenderingContext2D | null {
    return null;
  }
}

class MockDocument extends MockNode {
  body: MockElement;
  head: MockElement;
  documentElement: MockElement;
  defaultView: Record<string, unknown>;
  activeElement: MockNode | null = null;

  constructor(defaultView: Record<string, unknown>) {
    super(9, "#document", null);
    this.defaultView = defaultView;
    this.documentElement = new MockElement("html", this);
    this.head = new MockElement("head", this);
    this.body = new MockElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }

  createElement(tagName: string): MockElement {
    if (tagName.toLowerCase() === "canvas") {
      return new MockCanvasElement(this);
    }
    return new MockElement(tagName, this);
  }

  createElementNS(ns: string, tagName: string): MockElement {
    return new MockElement(tagName, this, ns);
  }

  createTextNode(text: string): MockTextNode {
    return new MockTextNode(text, this);
  }

  createComment(data: string): MockCommentNode {
    return new MockCommentNode(data, this);
  }
}

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return [42, 128, 224];
}

function createRealistic2DContext(canvas: {
  width: number;
  height: number;
}): CanvasRenderingContext2D {
  let fillStyle = "#141518";
  let rgba = new Uint8ClampedArray(Math.max(1, canvas.width) * Math.max(1, canvas.height) * 4);
  let lastW = Math.max(1, canvas.width);
  let lastH = Math.max(1, canvas.height);

  const ensureBuffer = () => {
    const w = Math.max(1, Math.floor(canvas.width || 1));
    const h = Math.max(1, Math.floor(canvas.height || 1));
    if (w !== lastW || h !== lastH || rgba.length !== w * h * 4) {
      lastW = w;
      lastH = h;
      rgba = new Uint8ClampedArray(w * h * 4);
    }
    return { w, h };
  };

  const paintSolid = (hex: string, x0 = 0, y0 = 0, rw?: number, rh?: number) => {
    const { w, h } = ensureBuffer();
    const [r, g, b] = parseHexToRgb(hex);
    const startX = Math.max(0, Math.floor(x0));
    const startY = Math.max(0, Math.floor(y0));
    const endX = Math.min(w, Math.ceil(x0 + (rw ?? w)));
    const endY = Math.min(h, Math.ceil(y0 + (rh ?? h)));
    for (let y = startY; y < endY; y += 1) {
      for (let x = startX; x < endX; x += 1) {
        const idx = (y * w + x) * 4;
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val: string) {
      fillStyle = typeof val === "string" ? val : "#141518";
    },
    strokeStyle: "#ffffff",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    clearRect: () => {
      ensureBuffer();
      rgba.fill(0);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      paintSolid(fillStyle, x, y, w, h);
    },
    strokeRect: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    clip: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    roundRect: () => {},
    fill: () => {
      const { w, h } = ensureBuffer();
      paintSolid(
        fillStyle,
        Math.floor(w * 0.2),
        Math.floor(h * 0.2),
        Math.ceil(w * 0.6),
        Math.ceil(h * 0.6),
      );
    },
    stroke: () => {},
    drawImage: () => {},
    measureText: (text: string) => ({ width: text.length * 8 }),
    fillText: (_text: string, x: number, y: number) => {
      const { w, h } = ensureBuffer();
      paintSolid(
        fillStyle,
        x,
        y,
        Math.max(8, Math.floor(w * 0.4)),
        Math.max(8, Math.floor(h * 0.2)),
      );
    },
    strokeText: () => {},
    setLineDash: () => {},
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    getImageData: (_sx: number, _sy: number, sw: number, sh: number) => {
      const { w, h } = ensureBuffer();
      const targetW = Math.max(1, Math.floor(sw || w));
      const targetH = Math.max(1, Math.floor(sh || h));
      const out = new Uint8ClampedArray(targetW * targetH * 4);
      const copyLen = Math.min(out.length, rgba.length);
      out.set(rgba.subarray(0, copyLen));
      return { width: targetW, height: targetH, data: out };
    },
    putImageData: (imageData: { data: Uint8ClampedArray }) => {
      ensureBuffer();
      const copyLen = Math.min(rgba.length, imageData.data.length);
      rgba.set(imageData.data.subarray(0, copyLen));
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

interface InstalledBrowserHarness {
  container: MockElement;
  cleanup: () => void;
}

function installBrowserDomWithReal2DCanvas(): InstalledBrowserHarness {
  const prevGlobals = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLCanvasElement: (globalThis as Record<string, unknown>).HTMLCanvasElement,
    Element: (globalThis as Record<string, unknown>).Element,
    Node: (globalThis as Record<string, unknown>).Node,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };

  const windowListeners = new Map<string, Set<(event: unknown) => void>>();
  const mockWindow: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    location: { search: "" },
    navigator: { platform: "MacIntel", userAgent: "Mozilla/5.0" },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent: () => true,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    HTMLElement: MockElement,
    HTMLCanvasElement: MockCanvasElement,
    HTMLIFrameElement: class MockIFrameElement extends MockElement {},
    SVGElement: MockElement,
    Element: MockElement,
    Node: MockNode,
  };

  const mockDocument = new MockDocument(mockWindow);
  mockWindow.document = mockDocument;
  mockWindow.window = mockWindow;

  const container = mockDocument.createElement("div");
  mockDocument.body.appendChild(container);

  // Mock HTMLCanvasElement.prototype.getContext("2d") to return a real working 2D context
  // that yields real Uint8ClampedArray pixel samples — the exact real-browser condition!
  const ctxByCanvas = new WeakMap<MockCanvasElement, CanvasRenderingContext2D>();
  MockCanvasElement.prototype.getContext = function getContext(type: string) {
    if (type !== "2d") return null;
    let ctx = ctxByCanvas.get(this);
    if (!ctx) {
      ctx = createRealistic2DContext(this);
      ctxByCanvas.set(this, ctx);
    }
    return ctx;
  };

  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = mockDocument;
  (globalThis as Record<string, unknown>).HTMLElement = MockElement;
  (globalThis as Record<string, unknown>).HTMLCanvasElement = MockCanvasElement;
  (globalThis as Record<string, unknown>).Element = MockElement;
  (globalThis as Record<string, unknown>).Node = MockNode;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    container,
    cleanup: () => {
      (globalThis as Record<string, unknown>).window = prevGlobals.window;
      (globalThis as Record<string, unknown>).document = prevGlobals.document;
      (globalThis as Record<string, unknown>).HTMLElement = prevGlobals.HTMLElement;
      (globalThis as Record<string, unknown>).HTMLCanvasElement = prevGlobals.HTMLCanvasElement;
      (globalThis as Record<string, unknown>).Element = prevGlobals.Element;
      (globalThis as Record<string, unknown>).Node = prevGlobals.Node;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
        prevGlobals.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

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
    zoomFit: () => {},
    showRulers: true,
    setShowRulers: () => {},
    showSafeGuides: false,
    setShowSafeGuides: () => {},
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
    undo: noopAsync,
    redo: noopAsync,
    exportAsset: async () => null,
    ...overrides,
  } as unknown as StudioStateController;
}

function TrackedViewport({
  studio,
  onRender,
}: {
  studio: StudioStateController;
  onRender: () => void;
}): ReactNode {
  onRender();
  return createElement(PhotoViewport, { studio });
}

describe("Issue #258: Photo Studio で文字・図形レイヤーを追加しても無限再描画クラッシュせず実画像サンプルが安定反映される", () => {
  let activeRoot: Root | null = null;
  let activeHarness: InstalledBrowserHarness | null = null;

  afterEach(async () => {
    if (activeRoot) {
      await act(async () => {
        activeRoot?.unmount();
      });
      activeRoot = null;
    }
    if (activeHarness) {
      activeHarness.cleanup();
      activeHarness = null;
    }
    vi.restoreAllMocks();
    photoProActions.resetPhotoProState();
  });

  it("シナリオ 1: 2D Canvas が実ピクセル RGBA を返す実ブラウザ条件下で PhotoViewport に文字レイヤーと図形レイヤーを追加しても Maximum update depth exceeded にならず、setMagicWandPreviewSample がループしない", async () => {
    photoProActions.resetPhotoProState();
    activeHarness = installBrowserDomWithReal2DCanvas();

    const client = createBrowserStudioClient();
    const emptyProject = await client.createProject({
      name: "Photo_NoCrash_258",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });

    const sampleSpy = vi.spyOn(photoProActions, "setMagicWandPreviewSample");
    let storeEmitCount = 0;
    const unsubscribe = subscribePhotoProState(() => {
      storeEmitCount += 1;
    });

    let renderCount = 0;
    const onRender = () => {
      renderCount += 1;
    };

    activeRoot = createRoot(activeHarness.container as unknown as Element);

    // 1. 初期状態（レイヤー 0 件）でマウント
    await act(async () => {
      activeRoot?.render(
        createElement(TrackedViewport, {
          studio: buildMockStudioController(emptyProject),
          onRender,
        }),
      );
    });
    expect(renderCount).toBeLessThanOrEqual(4);
    expect(getPhotoProState().magicWandPreviewSample).toBeNull();

    // 2. 文字レイヤーを追加 — 修正前はここで即座に Maximum update depth exceeded でクラッシュしていた
    const withText = await client.addLayer({
      projectId: emptyProject.id,
      name: "見出しテキスト",
      kind: "text",
      textSpec: {
        text: "テスト見出し",
        fontFamily: "Noto Sans JP",
        fontSize: 72,
        colorHex: "#FFFFFF",
        align: "center",
        lineHeight: 1.2,
        outlineColorHex: null,
        outlineWidth: null,
      },
    });
    const textLayerId = withText.layers[withText.layers.length - 1]?.id ?? null;

    renderCount = 0;
    sampleSpy.mockClear();
    storeEmitCount = 0;

    await act(async () => {
      activeRoot?.render(
        createElement(TrackedViewport, {
          studio: buildMockStudioController(withText, { selectedLayerId: textLayerId }),
          onRender,
        }),
      );
    });

    // 再描画回数・サンプル更新回数ともに安定収束していること（無限ループゼロ）
    expect(renderCount).toBeLessThanOrEqual(4);
    expect(sampleSpy.mock.calls.length).toBeLessThanOrEqual(2);
    expect(storeEmitCount).toBeLessThanOrEqual(2);

    const textSample = resolveProjectMagicWandPreviewSample(getPhotoProState(), withText.id);
    expect(textSample).not.toBeNull();
    expect(textSample?.width).toBe(128);
    expect(textSample?.height).toBe(72);
    expect(textSample?.rgba).toBeInstanceOf(Uint8ClampedArray);
    expect(textSample?.rgba.length).toBe(128 * 72 * 4);

    // 3. さらに図形レイヤー（solid_fill）を追加しても安定収束すること
    const withShape = await client.addLayer({
      projectId: withText.id,
      name: "強調シェイプ",
      kind: "solid_fill",
      fillHex: "#2563EB",
    });
    const shapeLayerId = withShape.layers[withShape.layers.length - 1]?.id ?? null;

    renderCount = 0;
    sampleSpy.mockClear();
    storeEmitCount = 0;

    await act(async () => {
      activeRoot?.render(
        createElement(TrackedViewport, {
          studio: buildMockStudioController(withShape, { selectedLayerId: shapeLayerId }),
          onRender,
        }),
      );
    });

    expect(renderCount).toBeLessThanOrEqual(4);
    expect(sampleSpy.mock.calls.length).toBeLessThanOrEqual(2);
    expect(storeEmitCount).toBeLessThanOrEqual(2);

    const shapeSample = resolveProjectMagicWandPreviewSample(getPhotoProState(), withShape.id);
    expect(shapeSample).not.toBeNull();
    expect(shapeSample?.layerId).toBe(shapeLayerId);

    // 4. MagicWandRefinePanel（PhotoInspector 経由）が実画像サンプルを受け取って表示できること
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(withShape, { selectedLayerId: shapeLayerId }),
        initialOpenSection: "magicWand",
      }),
    );
    expect(inspectorHtml).toContain('data-preview-source="live-photo"');
    expect(inspectorHtml).toContain("実画像連動 (128×72)");

    // 5. 同一内容の setMagicWandPreviewSample 呼び出しは完全な no-op（ストア通知ゼロ）
    storeEmitCount = 0;
    if (shapeSample) {
      photoProActions.setMagicWandPreviewSample({
        projectId: shapeSample.projectId,
        layerId: shapeSample.layerId,
        width: shapeSample.width,
        height: shapeSample.height,
        rgba: new Uint8ClampedArray(shapeSample.rgba),
      });
    }
    expect(storeEmitCount).toBe(0);

    // 6. 無関係な transient UI 状態更新でも resolveEffectiveProject の参照が安定していること
    const refBefore = resolveEffectiveProject(withShape, getPhotoProState());
    await act(async () => {
      photoProActions.setMagicWandSeedPickActive(true);
    });
    const refAfterSeedPick = resolveEffectiveProject(withShape, getPhotoProState());
    expect(refAfterSeedPick).toBe(refBefore);

    unsubscribe();
  });

  it("シナリオ 2: App 全体を実 2D Canvas 環境でマウントし、文字レイヤーと図形レイヤーを連続追加しても画面が真っ暗にならず UI とレイヤー一覧が維持される", async () => {
    photoProActions.resetPhotoProState();
    activeHarness = installBrowserDomWithReal2DCanvas();
    const client = createBrowserStudioClient();

    activeRoot = createRoot(activeHarness.container as unknown as Element);

    await act(async () => {
      activeRoot?.render(createElement(App, { client, initialStudioMode: "photo" }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(activeHarness.container.textContent.length).toBeGreaterThan(100);

    // App のレイヤー追加ボタン（「テキストレイヤーを追加」「シェイプレイヤーを追加」）が存在し、
    // クリック操作で文字・図形レイヤーを連続追加してもクラッシュせず画面とサンプルが維持されること
    const findButton = (ariaLabel: string) =>
      activeHarness?.container
        .querySelectorAll((el) => el.tagName === "BUTTON")
        .find((btn) => btn.getAttribute("aria-label") === ariaLabel);

    const invokeReactClick = (el: MockElement | undefined) => {
      expect(el).toBeDefined();
      const propsKey = Object.keys(el as unknown as Record<string, unknown>).find((k) =>
        k.startsWith("__reactProps$"),
      );
      expect(propsKey).toBeTruthy();
      const props = (el as unknown as Record<string, { onClick?: () => void }>)[propsKey ?? ""];
      expect(typeof props?.onClick).toBe("function");
      props?.onClick?.();
    };

    const sampleSpy = vi.spyOn(photoProActions, "setMagicWandPreviewSample");

    await act(async () => {
      invokeReactClick(findButton("テキストレイヤーを追加"));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(activeHarness.container.textContent.length).toBeGreaterThan(100);
    expect(sampleSpy.mock.calls.length).toBeLessThanOrEqual(3);

    await act(async () => {
      invokeReactClick(findButton("シェイプレイヤーを追加"));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(activeHarness.container.textContent.length).toBeGreaterThan(100);
    expect(sampleSpy.mock.calls.length).toBeLessThanOrEqual(6);

    const liveSample = getPhotoProState().magicWandPreviewSample;
    expect(liveSample).not.toBeNull();
    expect(liveSample?.width).toBe(128);
    expect(liveSample?.height).toBe(72);

    // ストア経由でも executeAddTextLayer / executeAddShapeLayer のコマンドが安全に動くこと
    const baseProj = await client.createProject({
      name: "Photo_Cmd_258",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    let currentProj = baseProj;
    const cmdStudio = buildMockStudioController(currentProj, {
      addLayerOfKind: async (kind, name) => {
        currentProj = await client.addLayer({ projectId: currentProj.id, name, kind });
      },
    });
    await act(async () => {
      await executeAddTextLayer(cmdStudio, "見出し", {
        text: "テスト見出し",
        fontFamily: "Noto Sans JP",
        fontSize: 64,
        colorHex: "#FFFFFF",
        align: "center",
        lineHeight: 1.2,
        outlineColorHex: null,
        outlineWidth: null,
      });
      await executeAddShapeLayer(cmdStudio, "図形", {
        kind: "rectangle",
        fillHex: "#2563EB",
        strokeHex: "#FFFFFF",
        strokeWidth: 2,
        cornerRadius: 12,
      });
    });
    expect(currentProj.layers.length).toBe(2);
    expect(activeHarness.container.textContent.length).toBeGreaterThan(100);
  });
});
