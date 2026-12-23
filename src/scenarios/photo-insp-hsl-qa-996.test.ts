import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { HistogramBuckets } from "../app/studioTypes";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  isStudioBlockingModalOpen,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import {
  createDefaultHslMixerState,
  createDefaultLevelsChannel,
  createDefaultLevelsState,
  type HslMixerState,
  type LevelsState,
  PhotoLevelsHslPanel,
  parseLevelsNumericDraft,
  updateHslBand,
} from "../features/inspector/PhotoLevelsHslPanel";
import {
  clearLevelsHslClipboard,
  createEmptyPhotoLevelsHslRecipeState,
  PHOTO_LEVELS_HSL_PACK_FORMAT,
  savePhotoLevelsHslRecipe,
  savePhotoLevelsHslRecipeState,
} from "../features/inspector/photoLevelsHslPresetStore";
import { photoCompareEyedropperActions } from "../features/photo/photoCompareEyedropperStore";
import { photoProActions } from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

const REPO_ROOT = process.cwd();
const LEVELS_SRC_PATH = resolve(REPO_ROOT, "src/features/inspector/PhotoLevelsHslPanel.tsx");
const INSPECTOR_SRC_PATH = resolve(REPO_ROOT, "src/features/inspector/PhotoInspector.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external deps, no dist/assets)
// ---------------------------------------------------------------------------
interface ListenerEntry {
  fn: (ev: unknown) => void;
  capture: boolean;
}

class TestNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: TestDocument | null;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  private listeners = new Map<string, ListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, doc: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): TestNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): TestNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get previousSibling(): TestNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
  }
  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild<T extends TestNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  insertBefore<T extends TestNode>(node: T, before: TestNode | null): T {
    if (!before) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const idx = this.childNodes.indexOf(before);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    this.childNodes.splice(idx, 0, node);
    return node;
  }
  contains(other: TestNode | null): boolean {
    let cur: TestNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
  dispatchListeners(type: string, ev: unknown) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) {
      if (item.capture) item.fn(ev);
    }
    for (const item of list) {
      if (!item.capture) item.fn(ev);
    }
  }
}

class TestText extends TestNode {
  data: string;
  constructor(text: string, doc: TestDocument) {
    super(3, "#text", doc);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
}

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  tabIndex = 0;
  className = "";
  id = "";
  files: unknown[] = [];
  scrollTop = 0;
  isContentEditable = false;
  href = "";
  download = "";
  onAnchorClick?: () => void;

  constructor(tag: string, doc: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase(), doc);
    this.tagName = ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const s = String(val);
    this.attributes.set(name, s);
    if (name === "id") this.id = s;
    if (name === "class") this.className = s;
    if (name === "type") this.type = s;
    if (name === "value") this.value = s;
    if (name === "tabindex") this.tabIndex = Number(s);
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "checked") this.checked = false;
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof TestText ? c.data : c instanceof TestElement ? c.textContent : ""))
      .join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new TestText(String(v), this.ownerDocument));
    }
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  getContext() {
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 256, bottom: 100, width: 256, height: 100, x: 0, y: 0 };
  }
  setPointerCapture() {}
  hasPointerCapture() {
    return false;
  }
  releasePointerCapture() {}
  scrollIntoView() {}
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    fireReactProp(this, "onFocus", {});
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    fireReactProp(this, "onBlur", {});
  }
  click() {
    if (this.tagName === "A" && this.onAnchorClick) {
      this.onAnchorClick();
      return;
    }
    fireReactProp(this, "onClick", { button: 0 });
  }
  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const match = (el: TestElement): boolean => {
      const tagAttr = selector.match(
        /^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:([$^]?=)"([^"]*)")?\]$/,
      );
      if (tagAttr) {
        const [, tag, attr, op, expected] = tagAttr;
        if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
        const val = el.getAttribute(attr);
        if (val === null) return false;
        if (!op) return true;
        if (op === "=") return val === expected;
        if (op === "$=") return val.endsWith(expected);
        if (op === "^=") return val.startsWith(expected);
        return false;
      }
      if (selector.startsWith("#")) return el.id === selector.slice(1);
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (match(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class TestDocument extends TestNode {
  activeElement: TestElement | null = null;
  body: TestElement;
  documentElement: TestElement;
  defaultView: Record<string, unknown> | null = null;
  onAnchorCreated?: (el: TestElement) => void;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string) {
    const el = new TestElement(tag, this);
    if (tag.toLowerCase() === "a" && this.onAnchorCreated) {
      this.onAnchorCreated(el);
    }
    return el;
  }
  createElementNS(ns: string, tag: string) {
    return new TestElement(tag, this, ns);
  }
  createTextNode(text: string) {
    return new TestText(text, this);
  }
  createComment(text: string) {
    return new TestText(text, this);
  }
  querySelector(selector: string) {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string) {
    return this.body.querySelectorAll(selector);
  }
}

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function fireReactProp(el: TestElement, propName: string, extra: Record<string, unknown> = {}) {
  let defaultPrevented = false;
  let stopped = false;
  const ev: Record<string, unknown> = {
    type: propName.slice(2).toLowerCase(),
    target: el,
    currentTarget: el,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    button: 0,
    pointerId: 1,
    clientX: 64,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    nativeEvent: null as unknown,
    ...extra,
  };
  ev.nativeEvent = ev;
  const fn = getReactProps(el)[propName];
  if (typeof fn === "function") fn(ev);
  return { defaultPrevented, stopped, ev };
}

function setInputValue(el: TestElement, nextValue: string) {
  el.value = nextValue;
  fireReactProp(el, "onChange", { target: el, currentTarget: el });
}

class TestWindow {
  private listeners = new Map<string, ListenerEntry[]>();
  addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type) ?? [];
    if (!list.some((item) => item.fn === fn && item.capture === capture)) {
      list.push({ fn, capture });
      this.listeners.set(type, list);
    }
  }
  removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opt?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }
  dispatch(type: string, ev: unknown) {
    for (const item of [...(this.listeners.get(type) ?? [])]) {
      if (item.capture) item.fn(ev);
    }
    for (const item of [...(this.listeners.get(type) ?? [])]) {
      if (!item.capture) item.fn(ev);
    }
  }
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
  requestAnimationFrame = (cb: FrameRequestCallback) =>
    globalThis.setTimeout(() => cb(Date.now()), 16) as unknown as number;
  cancelAnimationFrame = (id: number) =>
    globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function makeHistogram(): HistogramBuckets {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  for (let i = 40; i <= 210; i += 1) {
    r[i] = 100;
    g[i] = 100;
    b[i] = 100;
    luma[i] = 100;
  }
  return {
    r,
    g,
    b,
    luma,
    maxCount: 100,
    shadowClipped: false,
    highlightClipped: false,
    meanRgb: [125, 125, 125],
  };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize | null,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.44",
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
    projectFilePath: project?.filePath ?? null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project?.id ?? null,
      lastRevision: project?.revision ?? 0,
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
    selectedLayerId: project?.layers[project.layers.length - 1]?.id ?? null,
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

let activeRoots: Root[] = [];
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

function installDomHarness() {
  const doc = new TestDocument();
  const win = Object.assign(new TestWindow(), {
    document: doc,
    HTMLElement: TestElement,
    HTMLIFrameElement: class extends TestElement {},
    SVGElement: TestElement,
    Element: TestElement,
    Node: TestNode,
    Text: TestText,
  });
  doc.defaultView = win as unknown as Record<string, unknown>;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("HTMLIFrameElement", class extends TestElement {});
  vi.stubGlobal("SVGElement", TestElement);
  vi.stubGlobal("ShadowRoot", class extends TestNode {});
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("Text", TestText);
  vi.stubGlobal("requestAnimationFrame", win.requestAnimationFrame);
  vi.stubGlobal("cancelAnimationFrame", win.cancelAnimationFrame);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  activeRoots.push(root);
  return { doc, win, container, root };
}

function mustQuery(root: TestElement, selector: string): TestElement {
  const el = root.querySelector(selector);
  if (!el) {
    throw new Error(`Expected element matching ${selector}`);
  }
  return el;
}

function mustFileInput(root: TestElement): TestElement {
  const el = root.querySelectorAll("input").find((item) => item.type === "file");
  if (!el) {
    throw new Error("Expected file input element");
  }
  return el;
}

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  for (const root of activeRoots) {
    await act(async () => {
      root.unmount();
    });
  }
  activeRoots = [];
  clearLevelsHslClipboard();
  photoCompareEyedropperActions.disarmEyedropper();
  photoProActions.resetPhotoProState();
  const actWarnings = consoleErrorSpy.mock.calls.filter((call: unknown[]) =>
    String(call[0] ?? "").includes("not wrapped in act"),
  );
  consoleErrorSpy.mockRestore();
  vi.unstubAllGlobals();
  expect(actWarnings).toEqual([]);
  expect(hasActiveModalEscapeHandler()).toBe(false);
  expect(isStudioBlockingModalOpen({ exportModalOpen: false }, { modalOpen: false })).toBe(false);
});

describe("Issue #996: PhotoLevelsHslPanel & PhotoInspector 全面 UX・安全性・視認性 QA", () => {
  it("シナリオ 1a: parseLevelsNumericDraft は全角と既存#711契約を保ちつつ不正・負値・-0・ガンマ下限未満を厳密拒否する", () => {
    const base = createDefaultLevelsChannel();
    expect(parseLevelsNumericDraft("inputBlack", "１２", base)).toBe(12);
    expect(parseLevelsNumericDraft("inputBlack", "＋２４", base)).toBe(24);
    expect(parseLevelsNumericDraft("gamma", "1.", base)).toBe(1);
    expect(parseLevelsNumericDraft("gamma", "１．５", base)).toBe(1.5);
    expect(parseLevelsNumericDraft("inputWhite", "３００", base)).toBe(255);
    expect(parseLevelsNumericDraft("inputBlack", "", base)).toBeNull();

    for (const bad of [
      "12abc",
      "50px",
      "1e2",
      "0x10",
      "1..2",
      "NaN",
      "Infinity",
      "-5",
      "-0",
      "+",
      "-",
      ".",
    ]) {
      expect(parseLevelsNumericDraft("inputBlack", bad, base), `bad inputBlack: ${bad}`).toBeNull();
    }
    expect(parseLevelsNumericDraft("gamma", "0", base)).toBeNull();
    expect(parseLevelsNumericDraft("gamma", "0.05", base)).toBeNull();
    expect(parseLevelsNumericDraft("gamma", "0.1", base)).toBe(0.1);
  });

  it("シナリオ 1b: 数値入力の IME / repeat / Enter→Blur 単回確定 / Esc→Blur 破棄 / 不正alert復元 / 同値再描画下書き保護 / SVGドラッグ開始キャンセル", async () => {
    const { container, root } = installDomHarness();
    const onLevelsChange = vi.fn();
    const storage = makeMemoryStorage();
    let levels: LevelsState = createDefaultLevelsState();
    const hsl: HslMixerState = createDefaultHslMixerState();

    const renderPanel = async (nextLevels: LevelsState) => {
      await act(async () => {
        root.render(
          createElement(PhotoLevelsHslPanel, {
            levels: nextLevels,
            hsl,
            histogram: makeHistogram(),
            onLevelsChange: (n) => {
              onLevelsChange(n);
              levels = n;
            },
            recipeStorage: storage,
          }),
        );
      });
    };

    const modalClose = vi.fn();
    const unregModal = registerModalEscapeHandler(modalClose);
    try {
      await renderPanel(levels);

      const blackInput = mustQuery(container, 'input[aria-label="入力黒点数値"]');
      // Invalid input -> blur shows role="alert" and restores value
      await act(async () => {
        blackInput.focus();
        setInputValue(blackInput, "12abc");
        blackInput.blur();
      });
      const feedbackEl = container.querySelector('[data-testid="levels-hsl-feedback"]');
      expect(feedbackEl?.getAttribute("role")).toBe("alert");
      expect(blackInput.value).toBe("0");
      expect(onLevelsChange).not.toHaveBeenCalled();

      // Same-value external re-render preserves active numeric draft
      await act(async () => {
        blackInput.focus();
        setInputValue(blackInput, "３０");
      });
      await renderPanel({ ...levels, rgb: { ...levels.rgb } });
      expect(blackInput.value).toBe("３０");

      // IME Enter/Escape ignored
      await act(async () => {
        fireReactProp(blackInput, "onKeyDown", { key: "Enter", isComposing: true });
        fireReactProp(blackInput, "onKeyDown", { key: "Escape", keyCode: 229 });
        // Repeat Enter ignored
        fireReactProp(blackInput, "onKeyDown", { key: "Enter", repeat: true });
      });
      expect(onLevelsChange).not.toHaveBeenCalled();
      expect(blackInput.value).toBe("３０");

      // Non-composing Enter -> immediate blur commits exactly ONCE and clears invalid alert
      await act(async () => {
        fireReactProp(blackInput, "onKeyDown", { key: "Enter" });
      });
      expect(onLevelsChange).toHaveBeenCalledTimes(1);
      expect(levels.rgb.inputBlack).toBe(30);
      await renderPanel(levels);
      expect(container.querySelector('[data-testid="levels-hsl-feedback"]')).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(true); // only modal itself

      // Escape via LIFO modal preemption cancels draft, blurs, zero commits, then next Esc closes modal
      await act(async () => {
        blackInput.focus();
        setInputValue(blackInput, "80");
      });
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(modalClose).not.toHaveBeenCalled();
      expect(onLevelsChange).toHaveBeenCalledTimes(1);
      expect(blackInput.value).toBe("30");
      await act(async () => {
        expect(invokeTopModalEscapeHandler()).toBe(true);
      });
      expect(modalClose).toHaveBeenCalledTimes(1);

      // Drag start cancels pending numeric draft
      await act(async () => {
        blackInput.focus();
        setInputValue(blackInput, "99");
      });
      const svg = mustQuery(container, '[data-testid="levels-histogram-svg"]');
      await act(async () => {
        fireReactProp(svg, "onPointerDown", { button: 0, pointerId: 7, clientX: 50 });
        fireReactProp(svg, "onPointerCancel", { pointerId: 7 });
      });
      expect(blackInput.value).toBe("30");

      // SVG slider arrow key repeat still nudges when non-IME, blocked during IME, and same-tick double arrow accumulates
      const blackHandle = mustQuery(container, 'polygon[data-levels-handle="input-black"]');
      await act(async () => {
        fireReactProp(blackHandle, "onKeyDown", { key: "ArrowRight", isComposing: true });
      });
      expect(onLevelsChange).toHaveBeenCalledTimes(1);
      await act(async () => {
        fireReactProp(blackHandle, "onKeyDown", { key: "ArrowRight", repeat: true });
        fireReactProp(blackHandle, "onKeyDown", { key: "ArrowRight", repeat: true });
      });
      expect(onLevelsChange).toHaveBeenCalledTimes(3);
      expect(levels.rgb.inputBlack).toBe(32);
      await renderPanel(levels);
    } finally {
      unregModal();
    }
  });

  it("シナリオ 1c & 2g: 複数マウント時の linearGradient ID 一意化、外部変更時の下書き破棄、案Aドラッグ後の案B整合", async () => {
    const { container, root } = installDomHarness();
    const storage = makeMemoryStorage();
    await act(async () => {
      root.render(
        createElement("div", null, [
          createElement(PhotoLevelsHslPanel, { key: "p1", recipeStorage: storage }),
          createElement(PhotoLevelsHslPanel, { key: "p2", recipeStorage: storage }),
        ]),
      );
    });
    const grads = container.querySelectorAll("linearGradient");
    expect(grads).toHaveLength(2);
    const id1 = grads[0].getAttribute("id");
    const id2 = grads[1].getAttribute("id");
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id2);

    // Single panel A/B drag consistency
    await act(async () => {
      root.render(createElement(PhotoLevelsHslPanel, { key: "single", recipeStorage: storage }));
    });
    const storeA = mustQuery(container, '[data-testid="levels-hsl-store-a-btn"]');
    const toggleAB = mustQuery(container, '[data-testid="levels-hsl-toggle-ab-btn"]');
    await act(async () => {
      storeA.click();
    });
    await act(async () => {
      toggleAB.click();
    });
    expect(toggleAB.getAttribute("aria-pressed")).toBe("true");
    const svg = mustQuery(container, '[data-testid="levels-histogram-svg"]');
    await act(async () => {
      fireReactProp(svg, "onPointerDown", { button: 0, pointerId: 2, clientX: 60 });
      fireReactProp(svg, "onPointerMove", { pointerId: 2, clientX: 80 });
      fireReactProp(svg, "onPointerUp", { pointerId: 2, clientX: 80 });
    });
    expect(toggleAB.getAttribute("aria-pressed")).toBe("false");
  });

  it("シナリオ 2a-f: レシピ削除 role=status、disabled 遮断と閲覧許可、window blur 非消去/閉鎖時 LIFO 解除、JSON 非同期競合/FileReader/clipboard失敗/遅延URL清掃/storage切替", async () => {
    const { container, root, win } = installDomHarness();
    const storage1 = makeMemoryStorage();
    const storage2 = makeMemoryStorage();
    const seeded = savePhotoLevelsHslRecipe(createEmptyPhotoLevelsHslRecipeState(), {
      name: "夕景レシピ",
      memo: "テスト",
      levels: createDefaultLevelsState(),
      hsl: updateHslBand(createDefaultHslMixerState(), "red", { saturation: 20 }),
    });
    expect(seeded.ok).toBe(true);
    if (seeded.ok) savePhotoLevelsHslRecipeState(seeded.state, storage1);

    // Clipboard reject mock
    const writeTextMock = vi.fn(async () => {
      throw new Error("denied");
    });
    vi.stubGlobal("navigator", { clipboard: { writeText: writeTextMock } });

    // Object URL mock
    const createObjectURL = vi.fn(() => "blob:test-996");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    await act(async () => {
      root.render(
        createElement(PhotoLevelsHslPanel, {
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          recipeStorage: storage1,
        }),
      );
    });

    // Duplicate recipe name -> role="alert"
    const nameInput = mustQuery(container, '[data-testid="levels-hsl-recipe-name"]');
    const saveBtn = mustQuery(container, '[data-testid="levels-hsl-recipe-save"]');
    await act(async () => {
      nameInput.focus();
      setInputValue(nameInput, "夕景レシピ");
      saveBtn.click();
    });
    expect(
      container.querySelector('[data-testid="levels-hsl-feedback"]')?.getAttribute("role"),
    ).toBe("alert");

    // Recipe name preserves text across window blur (Alt/Cmd+Tab), ignores Escape repeat, clears via Escape
    await act(async () => {
      nameInput.focus();
      setInputValue(nameInput, "一時名");
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      win.dispatch("blur", {});
    });
    expect(nameInput.value).toBe("一時名");
    await act(async () => {
      fireReactProp(nameInput, "onKeyDown", { key: "Escape", repeat: true });
    });
    expect(nameInput.value).toBe("一時名");
    await act(async () => {
      fireReactProp(nameInput, "onKeyDown", { key: "Escape" });
    });
    expect(nameInput.value).toBe("");
    await act(async () => {
      nameInput.blur();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);

    // Closing JSON drawer while jsonText is focused immediately clears LIFO Escape handler
    const jsonTextarea = mustQuery(container, '[data-testid="levels-hsl-json-textarea"]');
    await act(async () => {
      jsonTextarea.focus();
      setInputValue(jsonTextarea, '{"recipes":[]}');
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    await act(async () => {
      win.dispatch("blur", {});
    });
    expect(jsonTextarea.value).toBe('{"recipes":[]}');
    const jsonToggle = mustQuery(container, '[data-testid="levels-hsl-json-toggle"]');
    await act(async () => {
      jsonToggle.click();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    await act(async () => {
      jsonToggle.click();
    });

    // Export JSON when clipboard rejects -> warn (role="alert"), NOT ok
    const exportBtn = mustQuery(container, '[data-testid="levels-hsl-json-export"]');
    await act(async () => {
      exportBtn.click();
      await Promise.resolve();
    });
    const exportFb = container.querySelector('[data-testid="levels-hsl-feedback"]');
    expect(exportFb?.getAttribute("role")).toBe("alert");
    expect(exportFb?.textContent).toContain("自動コピーに失敗");

    // Download JSON -> deferred revokeObjectURL (not synchronous!)
    const dlBtn = mustQuery(container, '[data-testid="levels-hsl-json-download"]');
    await act(async () => {
      dlBtn.click();
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    // Download JSON error -> role="alert"
    createObjectURL.mockImplementationOnce(() => {
      throw new Error("blob boom");
    });
    await act(async () => {
      dlBtn.click();
    });
    expect(
      container.querySelector('[data-testid="levels-hsl-feedback"]')?.getAttribute("role"),
    ).toBe("alert");

    // Normal recipe deletion -> role="status" (NOT alert)
    const delBtn = mustQuery(container, '[data-testid="levels-hsl-recipe-delete"]');
    await act(async () => {
      delBtn.click();
    });
    expect(
      container.querySelector('[data-testid="levels-hsl-feedback"]')?.getAttribute("role"),
    ).toBe("status");

    // Async file import uses currentTarget, respects latest duplicateMode, ignores stale on storage switch
    let resolveFile!: (text: string) => void;
    const delayedFile = {
      text: () =>
        new Promise<string>((r) => {
          resolveFile = r;
        }),
    };
    const fileInput = mustFileInput(container);
    fileInput.value = "C:\\fake\\pack.json";
    fileInput.files = [delayedFile];
    await act(async () => {
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
    });
    expect(fileInput.value).toBe("");

    // Switch recipeStorage while file read is pending -> stale response MUST be discarded
    await act(async () => {
      root.render(
        createElement(PhotoLevelsHslPanel, {
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          recipeStorage: storage2,
        }),
      );
    });
    await act(async () => {
      resolveFile(
        JSON.stringify({
          format: PHOTO_LEVELS_HSL_PACK_FORMAT,
          version: 1,
          recipes: [
            {
              name: "古い応答",
              levels: createDefaultLevelsState(),
              hsl: createDefaultHslMixerState(),
            },
          ],
        }),
      );
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="levels-hsl-recipes-count"]')?.textContent).toBe(
      "0",
    );

    // FileReader fallback error -> role="alert"
    class FailingFileReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      error = new Error("read fail");
      result: string | null = null;
      readAsText() {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("FileReader", FailingFileReader);
    fileInput.files = [{}]; // no .text() -> uses FileReader fallback
    await act(async () => {
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(
      container.querySelector('[data-testid="levels-hsl-feedback"]')?.getAttribute("role"),
    ).toBe("alert");

    // disabled={true}: JSON drawer blocked, hidden file input stays non-disabled, read-only channel tabs still switch
    await act(async () => {
      root.render(
        createElement(PhotoLevelsHslPanel, {
          disabled: true,
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          recipeStorage: storage2,
        }),
      );
    });
    expect(container.querySelector('[data-testid="levels-hsl-json-export"]')?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="levels-hsl-json-download"]')?.disabled).toBe(
      true,
    );
    expect(container.querySelector('[data-testid="levels-hsl-json-textarea"]')?.disabled).toBe(
      true,
    );
    expect(container.querySelector('[data-testid="levels-hsl-json-import"]')?.disabled).toBe(true);
    expect(
      container.querySelector('[data-testid="levels-hsl-json-duplicate-mode"]')?.disabled,
    ).toBe(true);
    expect(container.querySelectorAll("input").find((el) => el.type === "file")?.disabled).toBe(
      false,
    );

    const rTab = mustQuery(container, 'button[data-levels-channel="r"]');
    await act(async () => {
      rTab.click();
    });
    expect(rTab.getAttribute("aria-selected")).toBe("true");
  });

  it("シナリオ 3: PhotoInspector の無効遮断・applyMasterAdjustment/applyPreset/applyCrop/スポイト戻す失敗 alert・同値作品切替リセット", async () => {
    const client = createBrowserStudioClient();
    const base1 = await client.createProject({
      name: "Insp_996_A",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const projA = await client.addLayer({
      projectId: base1.id,
      name: "PhotoA",
      kind: "image",
      sourcePath: "/a.png",
    });
    const base2 = await client.createProject({
      name: "Insp_996_B",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const projB = await client.addLayer({
      projectId: base2.id,
      name: "PhotoB",
      kind: "image",
      sourcePath: "/b.png",
    });

    const { container, root } = installDomHarness();

    // 1. project === null disables master controls and crop frame edit button
    const nullStudio = buildMockStudio(null);
    await act(async () => {
      root.render(createElement(PhotoInspector, { studio: nullStudio, initialOpenSection: "all" }));
    });
    expect(container.querySelector('[data-testid="photo-crop-frame-edit-btn"]')?.disabled).toBe(
      true,
    );
    expect(
      container.querySelector('[data-testid="photo-inspector-open-sns-batch-btn"]')?.disabled,
    ).toBe(true);
    const presetFieldset = mustQuery(
      container,
      'fieldset[aria-label="ワンクリック色調プリセット"]',
    );
    const nullPresetButtons = presetFieldset.querySelectorAll("button");
    expect(nullPresetButtons.length).toBeGreaterThan(0);
    for (const btn of nullPresetButtons) {
      expect(btn.disabled).toBe(true);
    }

    // 2. applyPreset rejects -> onPresetApplied MUST NOT run, role="alert" banner appears
    let rejectAdj!: (err: Error) => void;
    const failingApply = vi.fn(
      () =>
        new Promise<void>((_res, rej) => {
          rejectAdj = rej;
        }),
    );
    const onPresetApplied = vi.fn();
    const studioA = buildMockStudio(projA, { applyMasterAdjustment: failingApply });

    await act(async () => {
      root.render(
        createElement(PhotoInspector, {
          studio: studioA,
          initialOpenSection: "grade",
          initialLevelsHslOpen: true,
          onPresetApplied,
        }),
      );
    });
    const presetBtn = mustQuery(
      container,
      'fieldset[aria-label="ワンクリック色調プリセット"]',
    ).querySelectorAll("button")[1];
    expect(presetBtn).toBeDefined();
    await act(async () => {
      presetBtn.click();
      rejectAdj(new Error("IPC failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onPresetApplied).not.toHaveBeenCalled();
    const alertBanner = container.querySelector('[data-testid="photo-inspector-error-banner"]');
    expect(alertBanner?.getAttribute("role")).toBe("alert");
    expect(alertBanner?.textContent).toContain("IPC failed");

    // 2b. Rapid double applyPreset: stale first resolution MUST NOT trigger onPresetApplied
    const resolvers: Array<() => void> = [];
    const racePresetCalls: string[] = [];
    const raceStudioA = buildMockStudio(projA, {
      applyMasterAdjustment: () =>
        new Promise<void>((res) => {
          resolvers.push(res);
        }),
    });
    await act(async () => {
      root.render(
        createElement(PhotoInspector, {
          studio: raceStudioA,
          initialOpenSection: "grade",
          initialLevelsHslOpen: true,
          onPresetApplied: (id) => {
            racePresetCalls.push(id);
          },
        }),
      );
    });
    const pButtons = mustQuery(
      container,
      'fieldset[aria-label="ワンクリック色調プリセット"]',
    ).querySelectorAll("button");
    await act(async () => {
      pButtons[1].click();
      pButtons[2].click();
    });
    expect(resolvers).toHaveLength(2);
    await act(async () => {
      resolvers[0]();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(racePresetCalls).toEqual([]);
    await act(async () => {
      resolvers[1]();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(racePresetCalls).toHaveLength(1);

    // 3. Store snapshot A in projA, launch delayed rejection on projA, then switch to projB (IDENTICAL neutral levels/hsl)
    let rejectStaleProjA!: (err: Error) => void;
    const staleRejectStudioA = buildMockStudio(projA, {
      applyMasterAdjustment: () =>
        new Promise<void>((_res, rej) => {
          rejectStaleProjA = rej;
        }),
    });
    await act(async () => {
      root.render(
        createElement(PhotoInspector, {
          studio: staleRejectStudioA,
          initialOpenSection: "grade",
          initialLevelsHslOpen: true,
        }),
      );
    });
    const storeA = mustQuery(container, '[data-testid="levels-hsl-store-a-btn"]');
    const toggleAB = mustQuery(container, '[data-testid="levels-hsl-toggle-ab-btn"]');
    await act(async () => {
      storeA.click();
      mustQuery(container, 'button[title="色調補正をすべてリセット"]').click();
    });
    expect(toggleAB.disabled).toBe(false);

    const studioB = buildMockStudio(projB);
    await act(async () => {
      root.render(
        createElement(PhotoInspector, {
          studio: studioB,
          initialOpenSection: "grade",
          initialLevelsHslOpen: true,
        }),
      );
    });
    await act(async () => {
      rejectStaleProjA(new Error("stale projA error"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="photo-inspector-error-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="levels-hsl-toggle-ab-btn"]')?.disabled).toBe(
      true,
    );

    // 3b. applyCrop rejection displays role="alert" banner
    let rejectCrop!: (err: Error) => void;
    const projBWithCrop = {
      ...projB,
      crop: { x: 10, y: 10, width: 1000, height: 600, rotationDeg: 0 },
    };
    const cropFailStudio = buildMockStudio(projBWithCrop, {
      applyCrop: () =>
        new Promise<void>((_res, rej) => {
          rejectCrop = rej;
        }),
    });
    await act(async () => {
      root.render(
        createElement(PhotoInspector, {
          studio: cropFailStudio,
          initialOpenSection: "cropStraighten",
        }),
      );
    });
    const cropResetBtn = mustQuery(container, '[data-testid="photo-crop-straighten-reset-btn"]');
    await act(async () => {
      cropResetBtn.click();
      rejectCrop(new Error("crop IPC failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    const cropAlert = container.querySelector('[data-testid="photo-inspector-error-banner"]');
    expect(cropAlert?.getAttribute("role")).toBe("alert");
    expect(cropAlert?.textContent).toContain("crop IPC failed");
    await act(async () => {
      mustQuery(container, '[data-testid="photo-inspector-error-dismiss"]').click();
    });

    // 4. Rapid effects dot reflects penCutout / groundReflection (wrapped in act for zero warnings)
    await act(async () => {
      photoProActions.setLayerPenCutout(
        projB.layers[0].id,
        {
          enabled: true,
          bypassed: false,
          showPathOverlay: false,
          curveMode: "polygon",
          presetId: null,
          invert: false,
          featherPx: 0,
          expandPx: 0,
          closed: true,
          points: [
            { id: "1", x: 0.1, y: 0.1 },
            { id: "2", x: 0.9, y: 0.1 },
            { id: "3", x: 0.5, y: 0.9 },
          ],
        },
        projB.id,
      );
      root.render(createElement(PhotoInspector, { studio: studioB, initialOpenSection: "grade" }));
    });
    const effectsTab = mustQuery(container, 'button[data-inspector-category="effects"]');
    expect(effectsTab.querySelector("span[aria-hidden]")).not.toBeNull();

    // 5. Dismiss error banner after sync throw from applyMasterAdjustment
    const throwingStudio = buildMockStudio(projB, {
      applyMasterAdjustment: () => {
        throw new Error("sync boom");
      },
    });
    await act(async () => {
      root.render(
        createElement(PhotoInspector, { studio: throwingStudio, initialOpenSection: "grade" }),
      );
    });
    const resetGradeBtn = mustQuery(container, 'button[title="色調補正をすべてリセット"]');
    await act(async () => {
      resetGradeBtn.click();
      await Promise.resolve();
    });
    const syncAlert = container.querySelector('[data-testid="photo-inspector-error-banner"]');
    expect(syncAlert?.getAttribute("role")).toBe("alert");
    expect(syncAlert?.textContent).toContain("sync boom");
    const dismissBtn = mustQuery(container, '[data-testid="photo-inspector-error-dismiss"]');
    await act(async () => {
      dismissBtn.click();
    });
    expect(container.querySelector('[data-testid="photo-inspector-error-banner"]')).toBeNull();

    // 6. Eyedropper undo async rejection surfaces role="alert" banner
    let rejectUndo!: (err: Error) => void;
    const undoFailStudio = buildMockStudio(projB, {
      applyMasterAdjustment: () =>
        new Promise<void>((_res, rej) => {
          rejectUndo = rej;
        }),
    });
    await act(async () => {
      photoCompareEyedropperActions.recordSampleApplied({
        mode: "gray",
        projectId: projB.id,
        rgb: [120, 120, 120],
        previousLevels: createDefaultLevelsState(),
        previousAdjustment: projB.masterAdjustment,
        message: "中間灰テスト",
      });
      root.render(
        createElement(PhotoInspector, { studio: undoFailStudio, initialOpenSection: "grade" }),
      );
    });
    const undoBtn = mustQuery(container, '[data-testid="tone-eyedropper-undo-btn"]');
    await act(async () => {
      undoBtn.click();
      rejectUndo(new Error("undo failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    const undoAlert = container.querySelector('[data-testid="photo-inspector-error-banner"]');
    expect(undoAlert?.getAttribute("role")).toBe("alert");
    expect(undoAlert?.textContent).toContain("undo failed");

    // 7. Rapid tab switches cancel prior requestAnimationFrame
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame");
    const origCancel = window.cancelAnimationFrame;
    const winCancelSpy = vi.fn((id: number) => origCancel(id));
    vi.stubGlobal("cancelAnimationFrame", winCancelSpy);
    const curveTab = mustQuery(container, 'button[data-inspector-category="detailColor"]');
    const frameTab = mustQuery(container, 'button[data-inspector-category="frameScopes"]');
    await act(async () => {
      curveTab.click();
      frameTab.click();
    });
    expect(winCancelSpy).toHaveBeenCalled();
    cancelSpy.mockRestore();
  });

  it("シナリオ 4: 対象 2 ファイルの静的テーマ・文字サイズ・無効状態監査", () => {
    const levelsSrc = readFileSync(LEVELS_SRC_PATH, "utf8");
    const inspectorSrc = readFileSync(INSPECTOR_SRC_PATH, "utf8");

    for (const [label, src] of [
      ["PhotoLevelsHslPanel.tsx", levelsSrc],
      ["PhotoInspector.tsx", inspectorSrc],
    ] as const) {
      expect(src, `${label} var(--...)/alpha`).not.toMatch(/bg-\[var\(--[^)]+\)\]\//);
      expect(src, `${label} hover:brightness-`).not.toMatch(/hover:brightness-/);
      expect(src, `${label} hover:text-[var(--status-danger)]`).not.toContain(
        "hover:text-[var(--status-danger)]",
      );
      expect(src, `${label} <10px or 10.5px`).not.toMatch(/text-\[(?:8|9|9\.5|10\.5)px\]/);
      expect(src, `${label} disabled:opacity-<100`).not.toMatch(
        /disabled:opacity-(?:[0-9]|[1-9][0-9])\b/,
      );
      expect(src, `${label} border-white/ or border-black/`).not.toMatch(
        /border-(?:white|black)\//,
      );
    }
    expect(levelsSrc).not.toContain("bg-[#141518]");
    expect(levelsSrc).not.toContain('fontSize="9"');
    expect(levelsSrc).not.toContain('fill="#555c6b"');
    expect(levelsSrc).not.toContain('id="st-levels-output-grad"');
  });
});
