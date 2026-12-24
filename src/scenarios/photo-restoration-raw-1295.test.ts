import fs from "node:fs";
import path from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { PhotoRestorationStudioPanel } from "../features/photo/PhotoRestorationStudioPanel";
import {
  applyPhotoRestoration,
  composeSplitPreviewRgba,
  computeRestorationMetrics,
  DARK_SVG_THEME,
  DEFAULT_PHOTO_RESTORATION_RECIPE,
  detectActivePresetId,
  escapeCsvCell,
  escapeMarkdownCell,
  exportRestorationCsv,
  exportRestorationJson,
  exportRestorationMarkdown,
  exportRestorationSvg,
  generateDeterministicRestorationTestImage,
  LIGHT_SVG_THEME,
  PHOTO_RESTORATION_FORMAT,
  PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES,
  PHOTO_RESTORATION_PRESETS,
  PHOTO_RESTORATION_SCHEMA_VERSION,
  PHOTO_RESTORATION_STORAGE_MAX_UTF8_BYTES,
  type PhotoRestorationImageBuffer,
  processPhotoRestorationPreview,
  sanitizeLocalPaths,
  scanAndParseStrictJson,
  utf8ByteLength,
  validateAndParseRestorationPackJson,
} from "../features/photo/photoRestorationUiEngine";
import {
  getPhotoRestorationSnapshot,
  PHOTO_RESTORATION_HISTORY_LIMIT,
  PHOTO_RESTORATION_STORAGE_KEY,
  photoRestorationActions,
} from "../features/photo/photoRestorationUiStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// --- Zero-dependency minimal DOM harness for real React 19 createRoot + StrictMode ---
class MiniNode {
  nodeType = 1;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value && this.ownerDocument) {
      this.appendChild(new MiniText(value, this.ownerDocument));
    }
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    bubbles?: boolean;
    [k: string]: unknown;
  }): boolean {
    if (!ev.target) ev.target = this;
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    if (ev.bubbles && this.parentNode) {
      this.parentNode.dispatchEvent(ev);
    }
    return true;
  }
}

class MiniText extends MiniNode {
  override nodeType = 3;
  nodeValue: string;
  constructor(text: string, doc: MiniDoc) {
    super();
    this.nodeValue = text;
    this.ownerDocument = doc;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = String(v);
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  href = "";
  download = "";
  width = 0;
  height = 0;
  files: unknown[] = [];

  constructor(tag: string, doc: MiniDoc) {
    super();
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }
  setAttribute(name: string, val: string): void {
    this.attributes.set(name, String(val));
    if (name === "value") this.value = String(val);
    if (name === "type") this.type = String(val);
    if (name === "disabled") this.disabled = true;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  getContext(): unknown {
    return null;
  }
  click(): void {
    this.ownerDocument?.onAnchorClick?.(this);
    const propsKey = Object.keys(this).find((k) => k.startsWith("__reactProps$"));
    if (propsKey) {
      const props = (this as unknown as Record<string, unknown>)[propsKey] as Record<
        string,
        unknown
      >;
      if (typeof props.onClick === "function") {
        (props.onClick as (ev: unknown) => void)({
          type: "click",
          target: this,
          currentTarget: this,
          preventDefault() {},
          stopPropagation() {},
        });
      }
    }
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement && matchesMini(node, selector)) {
        out.push(node);
      }
      for (const ch of node.childNodes) walk(ch);
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 100, height: 20, right: 100, bottom: 20 };
  }
  focus(): void {}
  blur(): void {}
}

function matchesMini(el: MiniElement, sel: string): boolean {
  const attrMatch = sel.match(/^\[([^=\]]+)="([^"]*)"\]$/);
  if (attrMatch) {
    return el.getAttribute(attrMatch[1]) === attrMatch[2];
  }
  const hasAttr = sel.match(/^\[([^=\]]+)\]$/);
  if (hasAttr) {
    return el.hasAttribute(hasAttr[1]);
  }
  return el.tagName === sel.toUpperCase();
}

class MiniDoc extends MiniNode {
  override nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  onAnchorClick?: (el: MiniElement) => void;
  constructor() {
    super();
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniText {
    const n = new MiniText(text, this);
    n.nodeType = 8;
    return n;
  }
  querySelectorAll(sel: string): MiniElement[] {
    return this.body.querySelectorAll(sel);
  }
  querySelector(sel: string): MiniElement | null {
    return this.body.querySelector(sel);
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) throw new Error(`No React props found on <${el.tagName}>`);
  return (el as unknown as Record<string, unknown>)[key] as Record<string, unknown>;
}

function fireChange(el: MiniElement, value: string): void {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    (props.onChange as (ev: unknown) => void)({
      type: "change",
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function fireClick(el: MiniElement): void {
  const props = getReactProps(el);
  if (typeof props.onClick === "function") {
    (props.onClick as (ev: unknown) => void)({
      type: "click",
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

function fireKeyDown(
  el: MiniElement,
  init: Partial<{
    key: string;
    repeat: boolean;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    isComposing: boolean;
    keyCode: number;
  }>,
): boolean {
  let prevented = false;
  const props = getReactProps(el);
  if (typeof props.onKeyDown === "function") {
    (props.onKeyDown as (ev: unknown) => void)({
      type: "keydown",
      key: init.key ?? "",
      repeat: Boolean(init.repeat),
      altKey: Boolean(init.altKey),
      ctrlKey: Boolean(init.ctrlKey),
      metaKey: Boolean(init.metaKey),
      isComposing: Boolean(init.isComposing),
      keyCode: init.keyCode ?? 0,
      nativeEvent: {
        isComposing: Boolean(init.isComposing),
        keyCode: init.keyCode ?? 0,
      },
      target: el,
      currentTarget: el,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {},
    });
  }
  return prevented;
}

function createMemoryStorage(): Storage & { map: Map<string, string>; failNextSet?: Error } {
  const map = new Map<string, string>();
  const store: Storage & { map: Map<string, string>; failNextSet?: Error } = {
    map,
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (store.failNextSet) {
        const err = store.failNextSet;
        store.failNextSet = undefined;
        throw err;
      }
      map.set(key, String(value));
    },
  };
  return store;
}

function createMockProject(id: string): ProjectSnapshotDto_Serialize {
  return {
    id,
    name: `Project ${id}`,
    canvas: {
      width: 1920,
      height: 1080,
      fps: 30,
      colorSpace: "srgb",
    },
    layers: [
      {
        id: "layer-1",
        name: "メイン写真",
        visible: true,
        opacity: 1,
        blendMode: "normal",
        layerType: "image",
        transform: {
          x: 0,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          anchorX: 0.5,
          anchorY: 0.5,
        },
        effects: [],
      },
    ],
    masterAdjustment: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    },
    colorWheels: {
      lift: { r: 0, g: 0, b: 0, master: 0 },
      gamma: { r: 0, g: 0, b: 0, master: 0 },
      gain: { r: 0, g: 0, b: 0, master: 0 },
      offset: { r: 0, g: 0, b: 0, master: 0 },
    },
  } as unknown as ProjectSnapshotDto_Serialize;
}

function buildMockStudio(project: ProjectSnapshotDto_Serialize): StudioStateController {
  const noop = async () => {};
  return {
    client: createBrowserStudioClient(),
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
    selectedLayerId: project.layers[0]?.id ?? null,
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
    showRulers: true,
    setShowRulers: () => {},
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
    createNewProject: noop,
    openProjectFromFile: noop,
    saveProject: noop,
    addImageFromFile: noop,
    addImageViaDialog: noop,
    importPsdFromFile: noop,
    importPsdViaDialog: noop,
    addLayerQuick: noop,
    deleteLayer: noop,
    setLayerVisibility: noop,
    setLayerOpacity: noop,
    setLayerBlendMode: noop,
    reorderLayers: noop,
    applyMasterAdjustment: noop,
    applyColorWheels: noop,
    applyCrop: noop,
    undo: noop,
    redo: noop,
    exportAsset: async () => null,
  } as unknown as StudioStateController;
}

class FakeFileReader {
  static instances: FakeFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  error: { message?: string } | null = null;
  aborted = false;
  readAsTextCalled = false;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeFileReader.instances.push(this);
  }
  readAsText(_file: unknown, _enc?: string): void {
    this.readAsTextCalled = true;
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

function installDomGlobals() {
  const prev = {
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
    localStorage: (globalThis as Record<string, unknown>).localStorage,
    FileReader: (globalThis as Record<string, unknown>).FileReader,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    Node: (globalThis as Record<string, unknown>).Node,
    Element: (globalThis as Record<string, unknown>).Element,
    ShadowRoot: (globalThis as Record<string, unknown>).ShadowRoot,
    HTMLIFrameElement: (globalThis as Record<string, unknown>).HTMLIFrameElement,
  };
  const doc = new MiniDoc();
  class FakeShadowRoot extends MiniNode {}
  class FakeHTMLIFrameElement extends MiniElement {}
  const win = {
    document: doc,
    addEventListener: () => {},
    removeEventListener: () => {},
    event: undefined,
    performance: globalThis.performance,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    HTMLIFrameElement: FakeHTMLIFrameElement,
    ShadowRoot: FakeShadowRoot,
    HTMLElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
  };
  (doc as unknown as { defaultView: unknown }).defaultView = win;
  const storage = createMemoryStorage();
  FakeFileReader.instances = [];
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "FileReader", {
    value: FakeFileReader,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Element", {
    value: MiniElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Node", {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "ShadowRoot", {
    value: FakeShadowRoot,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLIFrameElement", {
    value: FakeHTMLIFrameElement,
    configurable: true,
    writable: true,
  });
  return {
    doc,
    storage,
    restore() {
      for (const r of activeRoots) {
        try {
          act(() => r.unmount());
        } catch {
          // ignore
        }
      }
      activeRoots = [];
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
        }
      }
    },
  };
}

let activeRoots: Root[] = [];

afterEach(() => {
  for (const r of activeRoots) {
    act(() => r.unmount());
  }
  activeRoots = [];
  photoRestorationActions.resetHydrationForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mountStrict(element: ReturnType<typeof createElement>, doc: MiniDoc) {
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);
  activeRoots.push(root);
  act(() => {
    root.render(createElement(StrictMode, null, element));
  });
  return {
    container,
    rerender(next: ReturnType<typeof createElement>) {
      act(() => {
        root.render(createElement(StrictMode, null, next));
      });
    },
    unmount() {
      act(() => root.unmount());
      activeRoots = activeRoots.filter((r) => r !== root);
    },
  };
}

describe("Issue #1295 写真修復・RAW現像スタジオ シナリオ", () => {
  it("S1: effects カテゴリ固定配列を維持し、他カテゴリでは内部パネル非描画・Escape リークゼロ", () => {
    const effects = PHOTO_INSPECTOR_CATEGORIES.find((c) => c.id === "effects");
    expect(effects?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const project = createMockProject("proj-s1");
    const htmlEffects = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudio(project),
        initialOpenSection: "filters",
      }),
    );
    expect(htmlEffects).toContain('data-testid="photo-inspector-photo-restoration-section"');
    expect(htmlEffects).toContain('data-testid="photo-restoration-studio-panel"');

    const htmlColor = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudio(project),
        initialOpenSection: "grade",
      }),
    );
    expect(htmlColor).not.toContain('data-testid="photo-restoration-studio-panel"');
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("S2 & S3: 実画像非フォールバック・分割境界・無劣化恒等性・輝度/色差独立性・パッチ半径差・明瞭度反転・平坦部保護・実指標算出", () => {
    const testImg = generateDeterministicRestorationTestImage(48, 36);
    const testImg2 = generateDeterministicRestorationTestImage(48, 36);
    expect(testImg.data).toEqual(testImg2.data);

    // Custom solid red/noise image proves NO silent fallback to deterministic test image
    const realImg: PhotoRestorationImageBuffer = {
      width: 16,
      height: 16,
      data: new Uint8ClampedArray(16 * 16 * 4),
    };
    for (let i = 0; i < 16 * 16; i += 1) {
      realImg.data[i * 4] = 200;
      realImg.data[i * 4 + 1] = 40;
      realImg.data[i * 4 + 2] = 60;
      realImg.data[i * 4 + 3] = 255;
    }
    const realPreview = processPhotoRestorationPreview(DEFAULT_PHOTO_RESTORATION_RECIPE, realImg);
    expect(realPreview.usedFallbackTestImage).toBe(false);
    expect(realPreview.after.data).toEqual(realImg.data);

    // Neutral identity
    const neutral = applyPhotoRestoration(testImg, DEFAULT_PHOTO_RESTORATION_RECIPE);
    expect(neutral.data).toEqual(testImg.data);

    // Luma NR only reduces luma noise while leaving chroma noise virtually untouched
    const lumaOnly = applyPhotoRestoration(testImg, {
      ...DEFAULT_PHOTO_RESTORATION_RECIPE,
      lumaStrength: 80,
      chromaStrength: 0,
      patchRadius: 1,
    });
    const mLuma = computeRestorationMetrics(testImg, lumaOnly);
    expect(mLuma.lumaNoiseReductionPct).toBeGreaterThan(20);
    expect(Math.abs(mLuma.chromaNoiseReductionPct)).toBeLessThan(8);

    // Chroma NR only reduces chroma noise while leaving luma noise virtually untouched
    const chromaOnly = applyPhotoRestoration(testImg, {
      ...DEFAULT_PHOTO_RESTORATION_RECIPE,
      lumaStrength: 0,
      chromaStrength: 85,
      patchRadius: 1,
    });
    const mChroma = computeRestorationMetrics(testImg, chromaOnly);
    expect(mChroma.chromaNoiseReductionPct).toBeGreaterThan(20);
    expect(Math.abs(mChroma.lumaNoiseReductionPct)).toBeLessThan(8);

    // Patch radius 1 vs 3 produces measurably distinct output
    const lumaR3 = applyPhotoRestoration(testImg, {
      ...DEFAULT_PHOTO_RESTORATION_RECIPE,
      lumaStrength: 80,
      patchRadius: 3,
    });
    expect(lumaR3.data).not.toEqual(lumaOnly.data);

    // Dehaze monotonically improves contrast recovery
    const dehaze30 = computeRestorationMetrics(
      testImg,
      applyPhotoRestoration(testImg, { ...DEFAULT_PHOTO_RESTORATION_RECIPE, dehaze: 30 }),
    );
    const dehaze90 = computeRestorationMetrics(
      testImg,
      applyPhotoRestoration(testImg, { ...DEFAULT_PHOTO_RESTORATION_RECIPE, dehaze: 90 }),
    );
    expect(dehaze90.contrastRecoveryPct).toBeGreaterThan(dehaze30.contrastRecoveryPct);

    // Clarity positive vs negative inversion
    const clarityPos = computeRestorationMetrics(
      testImg,
      applyPhotoRestoration(testImg, { ...DEFAULT_PHOTO_RESTORATION_RECIPE, clarity: 80 }),
    );
    const clarityNeg = computeRestorationMetrics(
      testImg,
      applyPhotoRestoration(testImg, { ...DEFAULT_PHOTO_RESTORATION_RECIPE, clarity: -80 }),
    );
    expect(clarityPos.edgeSharpnessDeltaPct).toBeGreaterThan(clarityNeg.edgeSharpnessDeltaPct);

    // Sharpen radius 0.5 vs 5.0 differs & threshold 25% suppresses flat noise amplification vs 0%
    const shR05 = applyPhotoRestoration(testImg, {
      ...DEFAULT_PHOTO_RESTORATION_RECIPE,
      sharpenAmount: 140,
      sharpenRadius: 0.5,
      sharpenThreshold: 0,
    });
    const shR50 = applyPhotoRestoration(testImg, {
      ...DEFAULT_PHOTO_RESTORATION_RECIPE,
      sharpenAmount: 140,
      sharpenRadius: 5.0,
      sharpenThreshold: 0,
    });
    expect(shR50.data).not.toEqual(shR05.data);

    const shThr0 = computeRestorationMetrics(testImg, shR05);
    const shThr25 = computeRestorationMetrics(
      testImg,
      applyPhotoRestoration(testImg, {
        ...DEFAULT_PHOTO_RESTORATION_RECIPE,
        sharpenAmount: 140,
        sharpenRadius: 0.5,
        sharpenThreshold: 25,
      }),
    );
    expect(shThr25.flatNoiseDeltaPct).toBeLessThan(shThr0.flatNoiseDeltaPct);

    // Split wipe boundaries 0% = 100% before, 100% = 100% after
    const split0 = composeSplitPreviewRgba(testImg, lumaOnly, 0);
    const split100 = composeSplitPreviewRgba(testImg, lumaOnly, 100);
    expect(split0.data).toEqual(testImg.data);
    expect(split100.data).toEqual(lumaOnly.data);
  });

  it("S4: 6 プリセット一意性・カスタム解除・50 段 Undo/Redo・Redo クリア・同値非積載・StrictMode 1操作1書込", () => {
    const sigs = new Set(PHOTO_RESTORATION_PRESETS.map((p) => JSON.stringify(p.recipe)));
    expect(PHOTO_RESTORATION_PRESETS).toHaveLength(6);
    expect(sigs.size).toBe(6);

    const p = PHOTO_RESTORATION_PRESETS[0];
    expect(detectActivePresetId(p.recipe)).toBe(p.id);
    expect(detectActivePresetId({ ...p.recipe, lumaStrength: p.recipe.lumaStrength + 1 })).toBe(
      "custom",
    );

    const env = installDomGlobals();
    try {
      const setItemSpy = vi.spyOn(env.storage, "setItem");
      // 55 consecutive mutations -> capped at 50 undos -> lands on mutation #5
      for (let i = 1; i <= 55; i += 1) {
        const res = photoRestorationActions.commitMutation("proj-undo", {
          ...DEFAULT_PHOTO_RESTORATION_RECIPE,
          lumaStrength: i,
        });
        expect(res.ok).toBe(true);
      }
      // Same-value no-op does not increment undo stack or write storage
      const writesBeforeNoop = setItemSpy.mock.calls.length;
      const noopRes = photoRestorationActions.commitMutation("proj-undo", {
        ...DEFAULT_PHOTO_RESTORATION_RECIPE,
        lumaStrength: 55,
      });
      expect(noopRes.changed).toBe(false);
      expect(setItemSpy.mock.calls.length).toBe(writesBeforeNoop);

      let snap = getPhotoRestorationSnapshot("proj-undo");
      expect(snap.undoCount).toBe(PHOTO_RESTORATION_HISTORY_LIMIT);
      for (let i = 0; i < 50; i += 1) {
        photoRestorationActions.undo("proj-undo");
      }
      snap = getPhotoRestorationSnapshot("proj-undo");
      expect(snap.recipe.lumaStrength).toBe(5);
      expect(snap.canUndo).toBe(false);
      expect(snap.canRedo).toBe(true);

      // New mutation after undo clears redo stack
      photoRestorationActions.commitMutation("proj-undo", {
        ...DEFAULT_PHOTO_RESTORATION_RECIPE,
        lumaStrength: 99,
      });
      expect(getPhotoRestorationSnapshot("proj-undo").canRedo).toBe(false);

      // StrictMode UI check: 1 click = 1 persisted write
      setItemSpy.mockClear();
      const mounted = mountStrict(
        createElement(PhotoRestorationStudioPanel, {
          projectId: "proj-strict",
          isOpen: true,
        }),
        env.doc,
      );
      const presetBtn = mounted.container.querySelector(
        '[data-testid="photo-restoration-preset-night_iso"]',
      );
      if (!presetBtn) throw new Error("presetBtn missing");
      act(() => fireClick(presetBtn));
      expect(setItemSpy).toHaveBeenCalledTimes(1);
    } finally {
      env.restore();
    }
  });

  it("S5: 作品分離・厳格JSONスキャナ・隔離保持・全変更ブロック・未ハイドレート保護・3点ロールバック・上限分離", () => {
    // 1) Scanner: depth 16 ok / 17 rejected (including empty arrays/objects)
    const d16Arr = `${"[".repeat(16)}${"]".repeat(16)}`;
    const d17Arr = `${"[".repeat(17)}${"]".repeat(17)}`;
    const d16Obj = `${'{"a":'.repeat(15)}{}${"}".repeat(15)}`;
    const d17Obj = `${'{"a":'.repeat(16)}{}${"}".repeat(16)}`;
    expect(
      scanAndParseStrictJson(d16Arr, { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictJson(d17Arr, { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson(d16Obj, { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 }).ok,
    ).toBe(true);
    expect(
      scanAndParseStrictJson(d17Obj, { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 }).ok,
    ).toBe(false);

    // 2) Unicode escaped pollution key rejected, string value "__proto__" allowed
    expect(
      scanAndParseStrictJson('{"\\u005f_proto__":1}', {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson('{"label":"__proto__"}', {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(true);

    // 3) Duplicate decoded key, trailing comma, trailing garbage, lone surrogate, ctrl char, overflow rejected
    expect(
      scanAndParseStrictJson('{"a":1,"\\u0061":2}', {
        maxUtf8Bytes: 1024,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson("[1,2,]", { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 }).ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson('{"a":1} extra', { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson('{"a":"\\uD800"}', { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson('{"a":"\x07"}', { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 })
        .ok,
    ).toBe(false);
    expect(
      scanAndParseStrictJson('{"a":1e309}', { maxUtf8Bytes: 1024, maxNodes: 100, maxDepth: 16 }).ok,
    ).toBe(false);

    // 4) Multibyte UTF-8 > 1 MiB rejected even when string.length < 1 MiB
    const multiBytePayload = `{"s":"${"あ".repeat(360_000)}"}`;
    expect(multiBytePayload.length).toBeLessThan(PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES);
    expect(utf8ByteLength(multiBytePayload)).toBeGreaterThan(PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES);
    expect(validateAndParseRestorationPackJson(multiBytePayload).ok).toBe(false);
    // Storage envelope allows > 1 MiB up to 4 MiB
    expect(
      scanAndParseStrictJson(multiBytePayload, {
        maxUtf8Bytes: PHOTO_RESTORATION_STORAGE_MAX_UTF8_BYTES,
        maxNodes: 100,
        maxDepth: 16,
      }).ok,
    ).toBe(true);

    // 5) __quarantined rejected at pack import entrance (top-level AND nested metrics)
    const sampleMetrics = computeRestorationMetrics(
      generateDeterministicRestorationTestImage(8, 8),
      generateDeterministicRestorationTestImage(8, 8),
    );
    expect(
      validateAndParseRestorationPackJson(
        JSON.stringify({
          __quarantined: true,
          format: PHOTO_RESTORATION_FORMAT,
          schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
          label: "x",
          updatedAt: "",
          recipe: DEFAULT_PHOTO_RESTORATION_RECIPE,
          metrics: sampleMetrics,
        }),
      ).ok,
    ).toBe(false);
    expect(
      validateAndParseRestorationPackJson(
        JSON.stringify({
          format: PHOTO_RESTORATION_FORMAT,
          schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
          label: "nested-q",
          updatedAt: "",
          recipe: DEFAULT_PHOTO_RESTORATION_RECIPE,
          metrics: { ...sampleMetrics, __quarantined: true },
        }),
      ).ok,
    ).toBe(false);
    // Prototype-chain key "toString" in recipe must be rejected
    expect(
      validateAndParseRestorationPackJson(
        JSON.stringify({
          format: PHOTO_RESTORATION_FORMAT,
          schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
          label: "proto-key",
          updatedAt: "",
          recipe: { ...DEFAULT_PHOTO_RESTORATION_RECIPE, toString: 1 },
          metrics: sampleMetrics,
        }),
      ).ok,
    ).toBe(false);

    // 6) Per-project quarantine preserves healthy sibling + blocks all writes until explicit clear
    const env = installDomGlobals();
    try {
      const seeded = {
        format: PHOTO_RESTORATION_FORMAT,
        schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
        projects: {
          healthy: {
            recipe: { ...DEFAULT_PHOTO_RESTORATION_RECIPE, dehaze: 40 },
            label: "健全作品",
            updatedAt: "2026-12-24T00:00:00Z",
            undoStack: [],
            redoStack: [],
          },
          corrupt: {
            recipe: { ...DEFAULT_PHOTO_RESTORATION_RECIPE, dehaze: 999 },
            label: "破損作品",
            updatedAt: "2026-12-24T00:00:00Z",
            undoStack: [],
            redoStack: [],
          },
        },
      };
      env.storage.setItem(PHOTO_RESTORATION_STORAGE_KEY, JSON.stringify(seeded));
      const rawBefore = env.storage.getItem(PHOTO_RESTORATION_STORAGE_KEY);

      // Unhydrated commitMutation hydrates FIRST then blocks quarantined scope
      const blockedMut = photoRestorationActions.commitMutation("corrupt", {
        ...DEFAULT_PHOTO_RESTORATION_RECIPE,
        dehaze: 10,
      });
      expect(blockedMut.ok).toBe(false);
      expect(photoRestorationActions.undo("corrupt").ok).toBe(false);
      expect(photoRestorationActions.redo("corrupt").ok).toBe(false);
      expect(env.storage.getItem(PHOTO_RESTORATION_STORAGE_KEY)).toBe(rawBefore);

      // Repeated reads return exact same cached alert reference
      const snap1 = getPhotoRestorationSnapshot("corrupt");
      const snap2 = getPhotoRestorationSnapshot("corrupt");
      expect(snap1.quarantined).toBe(true);
      expect(snap1.alertMessage).toBe(snap2.alertMessage);

      // Healthy project stays completely usable & isolated
      expect(getPhotoRestorationSnapshot("healthy").recipe.dehaze).toBe(40);
      expect(
        photoRestorationActions.commitMutation("healthy", {
          ...DEFAULT_PHOTO_RESTORATION_RECIPE,
          dehaze: 55,
        }).ok,
      ).toBe(true);
      expect(getPhotoRestorationSnapshot("corrupt").quarantined).toBe(true);

      // 3-point rollback on storage setItem error
      const beforeFail = getPhotoRestorationSnapshot("healthy");
      env.storage.failNextSet = new Error("quota exceeded");
      const failed = photoRestorationActions.commitMutation("healthy", {
        ...DEFAULT_PHOTO_RESTORATION_RECIPE,
        dehaze: 88,
      });
      expect(failed.ok).toBe(false);
      const afterFail = getPhotoRestorationSnapshot("healthy");
      expect(afterFail.recipe.dehaze).toBe(beforeFail.recipe.dehaze);
      expect(afterFail.undoCount).toBe(beforeFail.undoCount);

      // Explicit clear lifts quarantine
      const cleared = photoRestorationActions.clearQuarantineAndReset("corrupt");
      expect(cleared.ok).toBe(true);
      expect(getPhotoRestorationSnapshot("corrupt").quarantined).toBe(false);
      expect(getPhotoRestorationSnapshot("corrupt").alertMessage).toBeNull();

      // projectId = "toString" must not collide with Object.prototype
      expect(getPhotoRestorationSnapshot("toString").undoCount).toBe(0);
      expect(
        photoRestorationActions.commitMutation("toString", {
          ...DEFAULT_PHOTO_RESTORATION_RECIPE,
          dehaze: 12,
        }).ok,
      ).toBe(true);
      expect(getPhotoRestorationSnapshot("toString").recipe.dehaze).toBe(12);

      // Empty reason quarantined marker must fall back to non-empty alert message
      photoRestorationActions.resetHydrationForTests();
      env.storage.setItem(
        PHOTO_RESTORATION_STORAGE_KEY,
        JSON.stringify({
          format: PHOTO_RESTORATION_FORMAT,
          schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
          projects: {
            "empty-reason": { __quarantined: true, rawPayload: "{bad}", reason: "   " },
          },
        }),
      );
      const emptyReasonSnap = getPhotoRestorationSnapshot("empty-reason");
      expect(emptyReasonSnap.quarantined).toBe(true);
      expect((emptyReasonSnap.alertMessage ?? "").trim().length).toBeGreaterThan(0);

      // Corrupt envelope raw payload stays preserved across blocked writes + secondary rollback error handled
      photoRestorationActions.resetHydrationForTests();
      const corruptEnvRaw = "{not-valid-json";
      env.storage.setItem(PHOTO_RESTORATION_STORAGE_KEY, corruptEnvRaw);
      expect(
        photoRestorationActions.commitMutation("any", {
          ...DEFAULT_PHOTO_RESTORATION_RECIPE,
          dehaze: 10,
        }).ok,
      ).toBe(false);
      expect(env.storage.getItem(PHOTO_RESTORATION_STORAGE_KEY)).toBe(corruptEnvRaw);
      expect(photoRestorationActions.getRawCorruptEnvelope()).toBe(corruptEnvRaw);
    } finally {
      env.restore();
    }
  });

  it("S6 & S7: CSV/MD/SVG 防御・blob: 3点検証・FileReader 境界・数値検証・確認モーダル LIFO Escape & 連打防止・IME/修飾キー非遮断・二重マウント ID 一意", () => {
    const img = generateDeterministicRestorationTestImage(24, 24);
    const recipe = PHOTO_RESTORATION_PRESETS[0].recipe;
    const metrics = computeRestorationMetrics(img, applyPhotoRestoration(img, recipe));

    // JSON round-trip with no __quarantined
    const json = exportRestorationJson(recipe, metrics, "テスト");
    expect(json).not.toContain("__quarantined");
    const parsedPack = validateAndParseRestorationPackJson(json);
    expect(parsedPack.ok).toBe(true);

    // CSV single BOM, formula guards, local path strip preserving http URL & v1.0 & 1/2
    const csv = exportRestorationCsv(
      recipe,
      metrics,
      "v1.0 1/2 https://example.com/a /Users/alice/secret.png",
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv).toContain("https://example.com/a");
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(csv).not.toContain("/Users/alice/secret.png");
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(escapeCsvCell(" \tfoo")).toBe("' \tfoo");
    expect(escapeCsvCell("\u00A0\tfoo")).toBe("'\u00A0\tfoo");
    expect(escapeCsvCell("\u3000\tfoo")).toBe("'\u3000\tfoo");
    expect(escapeCsvCell("\u200B\rfoo")).toBe('"\'\u200B\rfoo"');
    expect(escapeCsvCell("\uFEFF\tfoo")).toBe("'\uFEFF\tfoo");
    expect(escapeCsvCell("\r+1")).toBe('"\'\r+1"');
    expect(escapeCsvCell("\u00A0=1")).toBe("'\u00A0=1");
    expect(escapeCsvCell("\u3000=1")).toBe("'\u3000=1");
    expect(escapeCsvCell("\u200B=1")).toBe("'\u200B=1");
    expect(escapeCsvCell("\uFEFF@cmd")).toBe("'\uFEFF@cmd");

    // Extension-less file:/// URI must be stripped while trailing v1.0 & literal __URL_PH_0__ remain intact
    expect(sanitizeLocalPaths("file:///Users/alice/project v1.0")).toBe("[ローカルパス省略] v1.0");
    expect(sanitizeLocalPaths("file:///etc/passwd")).toBe("[ローカルパス省略]");
    expect(sanitizeLocalPaths("https://example.com/a __URL_PH_0__ 1/2")).toBe(
      "https://example.com/a __URL_PH_0__ 1/2",
    );

    // Markdown single-pass escape, BOM scheme neutralize, NaN -> "—"
    const md = exportRestorationMarkdown(
      recipe,
      { ...metrics, lumaNoiseReductionPct: Number.NaN },
      "\uFEFFjavascript:alert(1) <img src=x> | /Users/bob/a.png v1.0",
    );
    expect(md).not.toContain("NaN");
    expect(md).not.toContain("javascript:");
    expect(md).toContain("javascript&#58;");
    expect(md).toContain("&lt;img");
    expect(md).not.toContain("&amp;lt;");
    expect(md).not.toContain("/Users/bob/a.png");
    expect(md).toContain("v1.0");
    expect(escapeMarkdownCell("file:///doc.txt v1.0")).toContain("v1.0");
    expect(sanitizeLocalPaths("https://example.com/x.png 1/2")).toBe(
      "https://example.com/x.png 1/2",
    );

    // SVG resolved HEX colors, XML escaped, no NaN/Infinity
    const svg = exportRestorationSvg(
      recipe,
      {
        ...metrics,
        edgeSharpnessDeltaPct: Number.NaN,
        contrastRecoveryPct: Number.POSITIVE_INFINITY,
      },
      'Test <&> "Q" /Users/eve/p.png',
      DARK_SVG_THEME,
    );
    expect(svg).not.toContain("var(--");
    expect(svg).not.toContain("NaN");
    expect(svg).not.toContain("Infinity");
    expect(svg).toContain("&lt;&amp;&gt;");
    expect(svg).toContain("&quot;Q&quot;");
    expect(exportRestorationSvg(recipe, metrics, "Light", LIGHT_SVG_THEME)).toContain("#eef1f6");

    // DOM: blob 3-point, FileReader bounds/abort/error, validation, modal LIFO & WeakSet, IME/modifier, unique IDs
    const env = installDomGlobals();
    vi.useFakeTimers();
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const revokedUrls: string[] = [];
    let blobSeq = 0;
    URL.createObjectURL = vi.fn(() => `blob:test-${++blobSeq}`);
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    try {
      const m1 = mountStrict(
        createElement(PhotoRestorationStudioPanel, { projectId: "proj-dom", isOpen: true }),
        env.doc,
      );
      const m2 = mountStrict(
        createElement(PhotoRestorationStudioPanel, { projectId: "proj-dom-2", isOpen: true }),
        env.doc,
      );

      // Unique IDs on double mount
      const ids = env.doc.querySelectorAll("[id]").map((el) => el.getAttribute("id") ?? "");
      expect(ids.every((id) => id.length > 0)).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);

      // Healthy state has 0 role="alert"
      expect(m1.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Invalid numeric input -> aria-invalid="true", single role="alert", no store corruption
      const beforeVal = getPhotoRestorationSnapshot("proj-dom").recipe.lumaStrength;
      const numInput = m1.container.querySelector(
        '[data-testid="photo-restoration-num-lumaStrength"]',
      );
      if (!numInput) throw new Error("numInput missing");
      act(() => fireChange(numInput, ""));
      expect(numInput.getAttribute("aria-invalid")).toBe("true");
      expect(m1.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(getPhotoRestorationSnapshot("proj-dom").recipe.lumaStrength).toBe(beforeVal);
      act(() => fireChange(numInput, "25"));
      expect(numInput.getAttribute("aria-invalid")).toBeNull();
      expect(m1.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
      expect(getPhotoRestorationSnapshot("proj-dom").recipe.lumaStrength).toBe(25);

      // Blob 3-point lifecycle: ① alive after click, ② revoked after timer, ③ revoked on unmount
      const expBtn = m1.container.querySelector('[data-testid="photo-restoration-export-csv"]');
      if (!expBtn) throw new Error("expBtn missing");
      act(() => fireClick(expBtn));
      expect(revokedUrls).toHaveLength(0); // ① alive synchronously after click
      act(() => vi.advanceTimersByTime(1100));
      expect(revokedUrls).toContain("blob:test-1"); // ② revoked after grace timer

      act(() => fireClick(expBtn));
      expect(revokedUrls).not.toContain("blob:test-2");
      m1.unmount();
      expect(revokedUrls).toContain("blob:test-2"); // ③ cleared & revoked immediately on unmount

      // FileReader: 1,048,577 B rejected before readAsText; empty file rejected; external abort shows alert
      const inp = m2.container.querySelector('[data-testid="photo-restoration-import-input"]');
      if (!inp) throw new Error("inp missing");
      act(() => {
        inp.files = [{ size: 1_048_577, name: "big.json" }];
        fireChange(inp, "");
      });
      expect(FakeFileReader.instances).toHaveLength(0);
      expect(m2.container.querySelectorAll('[role="alert"]')).toHaveLength(1);

      act(() => {
        inp.files = [{ size: 1_048_576, name: "ok.json" }];
        fireChange(inp, "");
      });
      expect(FakeFileReader.instances).toHaveLength(1);
      const r1 = FakeFileReader.instances[0];
      expect(r1.readAsTextCalled).toBe(true);
      act(() => {
        r1.error = null;
        r1.onerror?.();
      });
      expect(m2.container.querySelector('[role="alert"]')?.textContent?.length).toBeGreaterThan(0);

      // FileReader: competing self-abort produces NO alert & ignores late onload; external onabort shows alert
      act(() => {
        inp.files = [{ size: 1_048_576, name: "a.json" }];
        fireChange(inp, "");
      });
      const rSelf = FakeFileReader.instances[1];
      act(() => {
        inp.files = [{ size: 1_048_576, name: "b.json" }];
        fireChange(inp, "");
      });
      const rExt = FakeFileReader.instances[2];
      expect(rSelf.aborted).toBe(true);
      act(() => {
        rSelf.result = exportRestorationJson(recipe, metrics, "LATE");
        rSelf.onload?.();
      });
      expect(
        m2.container.querySelector('[data-testid="photo-restoration-confirm-modal"]'),
      ).toBeNull();
      act(() => {
        rExt.onabort?.();
      });
      expect(m2.container.querySelectorAll('[role="alert"]')).toHaveLength(1);

      // Real onKeyDown check on active undoBtn (IME, repeat, Ctrl/Alt/Meta ignored; plain Enter activates)
      const presetBtn2 = m2.container.querySelector(
        '[data-testid="photo-restoration-preset-night_iso"]',
      );
      if (!presetBtn2) throw new Error("presetBtn2 missing");
      act(() => fireClick(presetBtn2));
      const undoBtn = m2.container.querySelector('[data-testid="photo-restoration-undo-btn"]');
      if (!undoBtn) throw new Error("undoBtn missing");
      expect(fireKeyDown(undoBtn, { key: "Enter", isComposing: true, keyCode: 229 })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", repeat: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", ctrlKey: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", altKey: true })).toBe(false);
      expect(fireKeyDown(undoBtn, { key: "Enter", metaKey: true })).toBe(false);
      expect(getPhotoRestorationSnapshot("proj-dom-2").undoCount).toBe(1);
      let enterPrevented = false;
      act(() => {
        enterPrevented = fireKeyDown(undoBtn, { key: "Enter" });
      });
      expect(enterPrevented).toBe(true);
      expect(getPhotoRestorationSnapshot("proj-dom-2").undoCount).toBe(0);

      // Confirm modal LIFO Escape, WeakSet double-click single execution & auto-close on disable
      const resetBtn = m2.container.querySelector('[data-testid="photo-restoration-reset-btn"]');
      if (!resetBtn) throw new Error("resetBtn missing");
      act(() => fireClick(presetBtn2));
      act(() => fireClick(resetBtn));
      expect(hasActiveModalEscapeHandler()).toBe(true);
      const okBtn = m2.container.querySelector('[data-testid="photo-restoration-confirm-ok"]');
      if (!okBtn) throw new Error("okBtn missing");
      const commitSpy = vi.spyOn(photoRestorationActions, "commitMutation");
      act(() => {
        fireClick(okBtn);
        fireClick(okBtn);
      });
      expect(commitSpy).toHaveBeenCalledTimes(1);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      act(() => fireClick(resetBtn));
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        invokeTopModalEscapeHandler();
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);
      expect(
        m2.container.querySelector('[data-testid="photo-restoration-confirm-modal"]'),
      ).toBeNull();

      // Reopen modal and verify auto-close when disabled becomes true
      act(() => fireClick(resetBtn));
      expect(hasActiveModalEscapeHandler()).toBe(true);
      m2.rerender(
        createElement(PhotoRestorationStudioPanel, {
          projectId: "proj-dom-2",
          isOpen: true,
          disabled: true,
        }),
      );
      expect(hasActiveModalEscapeHandler()).toBe(false);
      m2.unmount();
    } finally {
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
      env.restore();
    }
  });

  it("テーマ規約: ハードコード色・rgba(・10px未満・disabled:opacity-(!=100)・truncate・maxLength=・bg/border/text-(white|black) がゼロ", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/features/photo/PhotoRestorationStudioPanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/rgba\(/);
    expect(src).not.toMatch(/text-\[(?:[0-9](?:\.[0-9]+)?)px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).not.toMatch(/\btruncate\b/);
    expect(src).not.toMatch(/\bmaxLength=/);
    expect(src).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(src).not.toMatch(/window\.addEventListener\(\s*["']keydown["']/);
  });
});
