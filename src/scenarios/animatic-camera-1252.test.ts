import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { AnimaticCameraOverlay } from "../features/storyboard/AnimaticCameraOverlay";
import { AnimaticCameraPanel } from "../features/storyboard/AnimaticCameraPanel";
import {
  ANIMATIC_CAMERA_ZOOM_MAX,
  type AnimaticCameraMotion,
  type AnimaticCameraPreset,
  BUILTIN_ANIMATIC_CAMERA_PRESETS,
  buildTimelineCameraKeyframes,
  computeFrameBoxNorm,
  computeViewportTransformCss,
  createDefaultAnimaticCameraMotion,
  evaluateAnimaticCameraAtProgress,
  evaluateAnimaticCameraAtTime,
  evaluateCubicBezier,
  validateAnimaticCameraMotion,
  validateHoldRatios,
} from "../features/storyboard/animaticCameraEngine";
import {
  ANIMATIC_CAMERA_PACK_SCHEMA,
  ANIMATIC_CAMERA_PACK_VERSION,
  createCameraHistory,
  createCustomCameraPreset,
  deleteCustomCameraPreset,
  exportAnimaticCameraCsv,
  exportAnimaticCameraMarkdown,
  exportAnimaticCameraPackJson,
  filterAndSortCameraPresets,
  getAllCameraPresets,
  importAnimaticCameraPackJson,
  loadAnimaticCameraProject,
  MAX_CAMERA_HISTORY,
  MAX_CAMERA_JSON_BYTES,
  MAX_CAMERA_JSON_DEPTH,
  MAX_CAMERA_JSON_NODES,
  MAX_CUSTOM_CAMERA_PRESETS,
  persistAnimaticCameraProject,
  pushCameraHistory,
  redoCameraHistory,
  resolveAnimaticCameraStorageKey,
  sanitizeCsvFormulaCell,
  sanitizeLocalAbsolutePaths,
  scanRawJsonSecurity,
  toggleCustomCameraPresetFavorite,
  undoCameraHistory,
  utf8ByteLength,
} from "../features/storyboard/animaticCameraStore";
import { StoryboardAnimaticMonitor } from "../features/storyboard/StoryboardAnimaticMonitor";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act + StrictMode DOM harness (zero ext deps)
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
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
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
  addEventListener() {}
  removeEventListener() {}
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

function getReactProps(el: TestElement): Record<string, unknown> | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      return (el as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
    }
  }
  return null;
}

function fireReactProp(el: TestElement, name: string, ev: Record<string, unknown> = {}) {
  const props = getReactProps(el);
  const fn = props?.[name];
  if (typeof fn === "function") {
    (fn as (e: unknown) => void)({
      target: el,
      currentTarget: el,
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: ev,
      ...ev,
    });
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
  href = "";
  download = "";
  files: unknown[] = [];
  isContentEditable = false;
  private capturedPointers = new Set<number>();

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
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, x: 0, y: 0 };
  }
  setPointerCapture(id: number) {
    this.capturedPointers.add(id);
  }
  hasPointerCapture(id: number) {
    return this.capturedPointers.has(id);
  }
  releasePointerCapture(id: number) {
    this.capturedPointers.delete(id);
  }
  click() {
    if (this.disabled) return;
    fireReactProp(this, "onClick", { button: 0 });
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    fireReactProp(this, "onFocus", {});
  }
  blur() {
    fireReactProp(this, "onBlur", {});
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
        return false;
      }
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
  defaultView: TestWindow | null = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new TestElement("html", this);
    this.body = new TestElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }
  createElement(tag: string) {
    return new TestElement(tag, this);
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

class TestWindow {
  innerWidth = 1280;
  innerHeight = 800;
  location = { search: "", href: "http://127.0.0.1/" };
  document: TestDocument;
  event: unknown = undefined;
  localStorage: Storage;
  HTMLIFrameElement = class {};
  private listeners = new Map<string, ListenerEntry[]>();
  private timers = new Map<number, { fn: () => void; ms: number; cleared: boolean }>();
  private nextTimerId = 1;

  constructor(storage: Storage, doc: TestDocument) {
    this.localStorage = storage;
    this.document = doc;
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
  dispatch(type: string, ev: Record<string, unknown> = {}) {
    const list = [...(this.listeners.get(type) ?? [])];
    const eventObj = {
      type,
      preventDefault: () => {},
      stopPropagation: () => {},
      ...ev,
    };
    for (const item of list) if (item.capture) item.fn(eventObj);
    for (const item of list) if (!item.capture) item.fn(eventObj);
  }
  setTimeout(fn: () => void, ms = 0): number {
    const id = this.nextTimerId++;
    this.timers.set(id, { fn, ms, cleared: false });
    return id;
  }
  clearTimeout(id: number) {
    const entry = this.timers.get(id);
    if (entry) entry.cleared = true;
  }
  flushTimer(id: number) {
    const entry = this.timers.get(id);
    if (entry && !entry.cleared) {
      entry.cleared = true;
      entry.fn();
    }
  }
  get activeTimerCount() {
    let count = 0;
    for (const entry of this.timers.values()) if (!entry.cleared) count += 1;
    return count;
  }
}

interface ControllableStorage extends Storage {
  readonly backing: Map<string, string>;
  mode: "ok" | "throw" | "mismatch";
}

function createControllableStorage(): ControllableStorage {
  const backing = new Map<string, string>();
  const state: ControllableStorage = {
    backing,
    mode: "ok",
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    key(i: number) {
      return Array.from(backing.keys())[i] ?? null;
    },
    removeItem(k: string) {
      backing.delete(k);
    },
    getItem(k: string) {
      const val = backing.get(k) ?? null;
      if (state.mode === "mismatch" && val !== null) {
        // Return tampered value only on immediate read-back after setItem
        if (val.includes("__MISMATCH_TRIGGER__")) return '{"tampered":true}';
      }
      return val;
    },
    setItem(k: string, v: string) {
      if (state.mode === "throw") throw new Error("QuotaExceededError");
      if (state.mode === "mismatch") {
        backing.set(k, `${v}__MISMATCH_TRIGGER__`);
        return;
      }
      backing.set(k, v);
    },
  };
  return state;
}

function assertNoNegativeZero(obj: unknown): void {
  if (typeof obj === "number") {
    expect(Number.isFinite(obj)).toBe(true);
    expect(Object.is(obj, -0)).toBe(false);
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) assertNoNegativeZero(item);
    return;
  }
  if (obj && typeof obj === "object") {
    for (const val of Object.values(obj as Record<string, unknown>)) {
      assertNoNegativeZero(val);
    }
  }
}

function byTestId(root: TestDocument, testId: string): TestElement | null {
  return root.querySelector(`[data-testid="${testId}"]`);
}

function mustTestId(root: TestDocument, testId: string): TestElement {
  const el = byTestId(root, testId);
  if (!el) throw new Error(`Missing data-testid="${testId}"`);
  return el;
}

describe("Issue #1252: 絵コンテ・アニマティック カメラワークスタジオ", () => {
  let doc: TestDocument;
  let win: TestWindow;
  let storage: ControllableStorage;
  let container: TestElement;
  let root: Root | null = null;
  let savedGlobals: Record<string, unknown>;
  let revokedUrls: string[];
  let createdCount: number;
  let clipboardMock: { writeText: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    savedGlobals = {
      window: (globalThis as Record<string, unknown>).window,
      document: (globalThis as Record<string, unknown>).document,
      navigatorDesc: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
      URL_createObjectURL: URL.createObjectURL,
      URL_revokeObjectURL: URL.revokeObjectURL,
    };
    storage = createControllableStorage();
    doc = new TestDocument();
    win = new TestWindow(storage, doc);
    doc.defaultView = win;
    container = doc.createElement("div");
    doc.body.appendChild(container);
    revokedUrls = [];
    createdCount = 0;
    clipboardMock = {
      writeText: vi.fn().mockResolvedValue(undefined),
    };

    Object.assign(globalThis, {
      window: win,
      document: doc,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: clipboardMock, platform: "MacIntel", userAgent: "Test" },
      configurable: true,
    });
    URL.createObjectURL = () => {
      createdCount += 1;
      return `blob:test-cam-${createdCount}`;
    };
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.push(url);
    };
  });

  afterEach(async () => {
    if (root) {
      const r = root;
      root = null;
      await act(async () => {
        r.unmount();
      });
    }
    Object.assign(globalThis, {
      window: savedGlobals.window,
      document: savedGlobals.document,
      IS_REACT_ACT_ENVIRONMENT: savedGlobals.IS_REACT_ACT_ENVIRONMENT,
    });
    if (savedGlobals.navigatorDesc) {
      Object.defineProperty(
        globalThis,
        "navigator",
        savedGlobals.navigatorDesc as PropertyDescriptor,
      );
    }
    URL.createObjectURL = savedGlobals.URL_createObjectURL as typeof URL.createObjectURL;
    URL.revokeObjectURL = savedGlobals.URL_revokeObjectURL as typeof URL.revokeObjectURL;
  });

  it("シナリオ1: 定番6プリセット方向・前後タメ厳格検証・非対称3次ベジェ補間・異常入力拒否", () => {
    expect(BUILTIN_ANIMATIC_CAMERA_PRESETS).toHaveLength(6);
    const byId = new Map(BUILTIN_ANIMATIC_CAMERA_PRESETS.map((p) => [p.id, p]));
    const fix = byId.get("cam-builtin-fix");
    const pan = byId.get("cam-builtin-pan-lr");
    const tilt = byId.get("cam-builtin-tilt-bu");
    const tu = byId.get("cam-builtin-tu");
    const tb = byId.get("cam-builtin-tb");
    const dutch = byId.get("cam-builtin-dutch");
    if (!fix || !pan || !tilt || !tu || !tb || !dutch) {
      throw new Error("Missing built-in camera preset");
    }

    expect(fix.motion.start).toEqual(fix.motion.end);
    expect(pan.motion.start.cx).toBeLessThan(pan.motion.end.cx);
    expect(pan.motion.start.cy).toBe(pan.motion.end.cy);
    expect(pan.motion.start.zoom).toBe(pan.motion.end.zoom);
    expect(pan.motion.start.rotationDeg).toBe(pan.motion.end.rotationDeg);
    expect(tilt.motion.start.cy).toBeGreaterThan(tilt.motion.end.cy);
    expect(tilt.motion.start.cx).toBe(tilt.motion.end.cx);
    expect(tu.motion.start.zoom).toBeLessThan(tu.motion.end.zoom);
    expect(tb.motion.start.zoom).toBeGreaterThan(tb.motion.end.zoom);
    expect(dutch.motion.start.cx).not.toBe(dutch.motion.end.cx);
    expect(dutch.motion.start.cy).not.toBe(dutch.motion.end.cy);
    expect(dutch.motion.start.zoom).toBeLessThan(dutch.motion.end.zoom);
    expect(dutch.motion.start.rotationDeg).not.toBe(dutch.motion.end.rotationDeg);

    // Hold-in / move / hold-out exactness + zero -0
    const sample = { ...dutch.motion, holdInRatio: 0.2, holdOutRatio: 0.25 };
    expect(evaluateAnimaticCameraAtProgress(sample, 0).keyframe).toEqual(sample.start);
    expect(evaluateAnimaticCameraAtProgress(sample, 0.2).phase).toBe("holdIn");
    expect(evaluateAnimaticCameraAtProgress(sample, 0.2).keyframe).toEqual(sample.start);
    const midA = evaluateAnimaticCameraAtProgress(sample, 0.475);
    const midB = evaluateAnimaticCameraAtProgress(sample, 0.475);
    expect(midA.phase).toBe("move");
    expect(midA).toEqual(midB);
    assertNoNegativeZero(midA);
    expect(evaluateAnimaticCameraAtProgress(sample, 0.75).phase).toBe("holdOut");
    expect(evaluateAnimaticCameraAtProgress(sample, 0.75).keyframe).toEqual(sample.end);
    expect(evaluateAnimaticCameraAtProgress(sample, 1).keyframe).toEqual(sample.end);

    // Asymmetric cubic-bezier must differ sharply from identity!
    const asym = evaluateCubicBezier(0.5, { x1: 0.1, y1: 0.9, x2: 0.2, y2: 1.0 });
    expect(asym).toBeGreaterThan(0.85);
    expect(asym).toBeLessThanOrEqual(1.0);
    assertNoNegativeZero(
      evaluateAnimaticCameraAtProgress(
        {
          start: { cx: -0, cy: -0, zoom: 1, rotationDeg: -0 },
          end: { cx: 0, cy: 0, zoom: 1, rotationDeg: 0 },
          holdInRatio: 0,
          holdOutRatio: 0,
          easing: "cubicBezier",
          cubicBezier: { x1: 0.1, y1: 0.9, x2: 0.2, y2: 1.0 },
        },
        Number.NaN,
      ),
    );

    // Strict hold ratio & invalid keyframe / bezier rejection
    expect(validateHoldRatios(0.3, 0.7).ok).toBe(false);
    expect(validateHoldRatios(0.5, 0.5).ok).toBe(false);
    expect(validateHoldRatios(-0.01, 0.2).ok).toBe(false);
    expect(validateHoldRatios(Number.NaN, 0.1).ok).toBe(false);
    expect(validateHoldRatios(0.49, 0.5).ok).toBe(true);
    expect(
      validateAnimaticCameraMotion({
        ...createDefaultAnimaticCameraMotion(),
        start: { cx: 0.5, cy: 0.5, zoom: 0, rotationDeg: 0 },
      }).ok,
    ).toBe(false);
    expect(
      validateAnimaticCameraMotion({
        ...createDefaultAnimaticCameraMotion(),
        end: { cx: 0.5, cy: 0.5, zoom: ANIMATIC_CAMERA_ZOOM_MAX + 1, rotationDeg: 0 },
      }).ok,
    ).toBe(false);
    expect(
      validateAnimaticCameraMotion({
        ...createDefaultAnimaticCameraMotion(),
        easing: "cubicBezier",
        cubicBezier: { x1: 1.2, y1: 0, x2: 0.5, y2: 1 },
      }).ok,
    ).toBe(false);
  });

  it("シナリオ2: 実DOM直接ドラッグ（pointerId照合・1ドラッグ1履歴・cancel/lostcapture/Esc/blur/カット切替取消）・2モード幾何一致", async () => {
    const motion: AnimaticCameraMotion = {
      start: { cx: 0.4, cy: 0.6, zoom: 1.25, rotationDeg: -4 },
      end: { cx: 0.7, cy: 0.3, zoom: 2.0, rotationDeg: 10 },
      holdInRatio: 0.1,
      holdOutRatio: 0.1,
      easing: "easeInOut",
      cubicBezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
      locked: false,
      presetId: null,
    };
    const evaluated = evaluateAnimaticCameraAtTime(motion, 2000, 4000, 30);
    const box = computeFrameBoxNorm(evaluated.keyframe);
    expect(box.width).toBeCloseTo(1 / evaluated.keyframe.zoom, 3);
    expect(computeViewportTransformCss(evaluated.keyframe)).toContain(
      `rotate(${-evaluated.keyframe.rotationDeg}deg)`,
    );

    const commits: Array<{ origin: AnimaticCameraMotion; next: AnimaticCameraMotion }> = [];
    const r = createRoot(container as unknown as Element);
    root = r;

    const renderOverlay = async (ownerKey: string, nextMotion: AnimaticCameraMotion) => {
      await act(async () => {
        r.render(
          createElement(
            StrictMode,
            null,
            createElement(AnimaticCameraOverlay, {
              ownerKey,
              displayMode: "stage",
              motion: nextMotion,
              evaluation: evaluateAnimaticCameraAtTime(nextMotion, 1000, 4000, 30),
              cutCode: "C-001",
              onDragCommit: (origin, next) => commits.push({ origin, next }),
            }),
          ),
        );
      });
    };

    await renderOverlay("p1:c1", motion);
    const handle = mustTestId(doc, "animatic-cam-handle-start");

    // 1. Valid drag ignores foreign pointerId:2 and commits exact 1 entry on pointerId:1 up
    await act(async () => {
      fireReactProp(handle, "onPointerDown", {
        button: 0,
        pointerType: "mouse",
        pointerId: 1,
        clientX: 100,
        clientY: 100,
      });
      win.dispatch("pointermove", { pointerId: 2, clientX: 300, clientY: 300 });
      win.dispatch("pointerup", { pointerId: 2, clientX: 300, clientY: 300 });
      win.dispatch("pointermove", { pointerId: 1, clientX: 180, clientY: 140 });
      win.dispatch("pointerup", { pointerId: 1, clientX: 180, clientY: 140 });
    });
    expect(commits).toHaveLength(1);
    expect(commits[0].next.start.cx).toBeCloseTo(0.6, 3);
    expect(commits[0].next.start.cy).toBeCloseTo(0.8, 3);

    // 2. Escape cancels drag & preempts behind modal LIFO
    const behindModalEscape = vi.fn();
    const unregModal = registerModalEscapeHandler(behindModalEscape);
    await act(async () => {
      fireReactProp(handle, "onPointerDown", {
        button: 0,
        pointerType: "mouse",
        pointerId: 3,
        clientX: 100,
        clientY: 100,
      });
      win.dispatch("pointermove", { pointerId: 3, clientX: 200, clientY: 100 });
      win.dispatch("keydown", { key: "Escape", isComposing: false, keyCode: 27 });
      win.dispatch("pointerup", { pointerId: 3, clientX: 200, clientY: 100 });
    });
    expect(commits).toHaveLength(1);
    expect(behindModalEscape).not.toHaveBeenCalled();
    unregModal();

    // 3. blur / pointercancel / lostpointercapture cancel cleanly
    for (const abortKind of ["blur", "pointercancel", "lostcapture"] as const) {
      await act(async () => {
        fireReactProp(handle, "onPointerDown", {
          button: 0,
          pointerType: "mouse",
          pointerId: 4,
          clientX: 100,
          clientY: 100,
        });
        win.dispatch("pointermove", { pointerId: 4, clientX: 220, clientY: 120 });
        if (abortKind === "blur") win.dispatch("blur", {});
        else if (abortKind === "pointercancel") win.dispatch("pointercancel", { pointerId: 4 });
        else fireReactProp(handle, "onLostPointerCapture", { pointerId: 4 });
        win.dispatch("pointerup", { pointerId: 4, clientX: 220, clientY: 120 });
      });
    }
    expect(commits).toHaveLength(1);

    // 4. Switching owning cut mid-drag cancels without committing to new cut
    await act(async () => {
      fireReactProp(handle, "onPointerDown", {
        button: 0,
        pointerType: "mouse",
        pointerId: 5,
        clientX: 100,
        clientY: 100,
      });
      win.dispatch("pointermove", { pointerId: 5, clientX: 260, clientY: 140 });
    });
    await renderOverlay("p1:c2", motion);
    await act(async () => {
      win.dispatch("pointerup", { pointerId: 5, clientX: 260, clientY: 140 });
    });
    expect(commits).toHaveLength(1);
  });

  it("シナリオ3: 実UIロック全経路（別カット選択中Undo/Redo貫通防御）・空文字数値拒否・作品分離・3点ロールバック・単一role=alert", async () => {
    const cuts = createDefaultStoryboardCuts();
    const r = createRoot(container as unknown as Element);
    root = r;

    const mountMonitor = async (projectId: string, playheadMs: number) => {
      await act(async () => {
        r.render(
          createElement(
            StrictMode,
            null,
            createElement(StoryboardAnimaticMonitor, {
              projectId,
              cuts,
              fps: 30,
              playheadMs,
              isPlaying: false,
              loopPlayback: false,
              onSetPlayheadMs: () => {},
              onTogglePlayback: () => {},
              onSetIsPlaying: () => {},
              onStepCut: () => {},
              onSetLoopPlayback: () => {},
              onSelectCut: () => {},
            }),
          ),
        );
      });
    };

    await mountMonitor("proj-A", 0);
    await act(async () => {
      mustTestId(doc, "animatic-camera-panel-toggle-btn").click();
    });
    await act(async () => {
      mustTestId(doc, "animatic-cam-preset-cam-builtin-pan-lr").click();
    });
    expect(mustTestId(doc, "animatic-cam-history-badge").textContent).toBe("1/50");

    // Empty string numeric input must NOT commit 0!
    await act(async () => {
      fireReactProp(mustTestId(doc, "animatic-cam-start-cx"), "onChange", {
        target: { value: "" },
      });
    });
    expect(doc.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(mustTestId(doc, "animatic-cam-history-badge").textContent).toBe("1/50");

    // Lock cut 0, then switch playhead to cut 1 (unlocked!) and attempt Undo -> MUST BE BLOCKED!
    await act(async () => {
      mustTestId(doc, "animatic-cam-lock-btn").click();
    });
    expect(mustTestId(doc, "animatic-cam-history-badge").textContent).toBe("2/50");
    await mountMonitor("proj-A", cuts[0].durationMs + 100);
    await act(async () => {
      mustTestId(doc, "animatic-cam-undo-btn").click();
    });
    expect(mustTestId(doc, "animatic-cam-history-badge").textContent).toBe("2/50");
    expect(doc.querySelectorAll('[role="alert"]')).toHaveLength(1);

    // Switch to proj-B -> completely isolated history & presets
    await mountMonitor("proj-B", 0);
    expect(mustTestId(doc, "animatic-cam-history-badge").textContent).toBe("0/50");
    expect(mustTestId(doc, "animatic-cam-undo-btn").disabled).toBe(true);

    // Storage read-back mismatch triggers full 3-point rollback across preset apply & custom save
    storage.mode = "mismatch";
    await act(async () => {
      mustTestId(doc, "animatic-cam-preset-cam-builtin-tu").click();
    });
    expect(mustTestId(doc, "animatic-cam-history-badge").textContent).toBe("0/50");
    expect(doc.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(storage.backing.get(resolveAnimaticCameraStorageKey("proj-B"))).toBeUndefined();

    // Non-object / array cuts & non-array customPresets corruption MUST emit warnings
    storage.mode = "ok";
    storage.backing.set(
      resolveAnimaticCameraStorageKey("proj-bad-cuts"),
      JSON.stringify({
        schema: ANIMATIC_CAMERA_PACK_SCHEMA,
        version: ANIMATIC_CAMERA_PACK_VERSION,
        cuts: [],
        customPresets: [],
      }),
    );
    expect(loadAnimaticCameraProject("proj-bad-cuts", storage).warning).toBeTruthy();
    storage.backing.set(
      resolveAnimaticCameraStorageKey("proj-bad-presets"),
      JSON.stringify({
        schema: ANIMATIC_CAMERA_PACK_SCHEMA,
        version: ANIMATIC_CAMERA_PACK_VERSION,
        cuts: {},
        customPresets: "invalid",
      }),
    );
    expect(loadAnimaticCameraProject("proj-bad-presets", storage).warning).toBeTruthy();
    storage.backing.set(
      resolveAnimaticCameraStorageKey("proj-bad-item"),
      JSON.stringify({
        schema: ANIMATIC_CAMERA_PACK_SCHEMA,
        version: ANIMATIC_CAMERA_PACK_VERSION,
        cuts: {},
        customPresets: [{ broken: true }],
      }),
    );
    expect(loadAnimaticCameraProject("proj-bad-item", storage).warning).toBeTruthy();

    // Store-level 50-step Undo/Redo cap + 64 custom presets + duplicate/favorite/search
    let hist = createCameraHistory({});
    for (let i = 1; i <= 52; i += 1) {
      hist = pushCameraHistory(hist, {
        c1: {
          ...createDefaultAnimaticCameraMotion(),
          start: { cx: 0.5, cy: 0.5, zoom: 1 + i * 0.01, rotationDeg: 0 },
        },
      });
    }
    expect(hist.past).toHaveLength(MAX_CAMERA_HISTORY);
    const undone = undoCameraHistory(hist);
    expect(redoCameraHistory(undone).present.c1?.start.zoom).toBeCloseTo(1.52, 4);
    expect(deleteCustomCameraPreset([], BUILTIN_ANIMATIC_CAMERA_PRESETS[0].id).ok).toBe(false);

    let customs: AnimaticCameraPreset[] = [];
    for (let i = 1; i <= MAX_CUSTOM_CAMERA_PRESETS; i += 1) {
      const res = createCustomCameraPreset(customs, {
        name: `独自ワーク ${i}`,
        memo: i === 3 ? "決戦カット" : "",
        motion: createDefaultAnimaticCameraMotion(),
      });
      expect(res.ok).toBe(true);
      if (res.ok) customs = res.customPresets;
    }
    expect(
      createCustomCameraPreset(customs, {
        name: "独自ワーク 65",
        motion: createDefaultAnimaticCameraMotion(),
      }).ok,
    ).toBe(false);
    expect(
      createCustomCameraPreset(customs, {
        name: "独自ワーク 1",
        motion: createDefaultAnimaticCameraMotion(),
      }).ok,
    ).toBe(false);
    const favList = toggleCustomCameraPresetFavorite(customs, customs[2].id);
    expect(filterAndSortCameraPresets(getAllCameraPresets(favList), "")[0].id).toBe(customs[2].id);
    expect(filterAndSortCameraPresets(getAllCameraPresets(favList), "決戦")).toHaveLength(1);
    expect(
      persistAnimaticCameraProject("proj-ok", { cutsById: {}, customPresets: [] }, storage).ok,
    ).toBe(true);
  });

  it("シナリオ4: タイムラインKF一致・CSV単一BOM/全数式防御/RFC4180/パス除去・JSON O(N)境界とoverwrite/rename/64件拒否", () => {
    const cuts = createDefaultStoryboardCuts();
    const dutch = BUILTIN_ANIMATIC_CAMERA_PRESETS.find((p) => p.id === "cam-builtin-dutch");
    if (!dutch) throw new Error("Missing dutch preset");
    const motion: AnimaticCameraMotion = { ...dutch.motion, locked: false, presetId: dutch.id };
    const cutsById = { [cuts[0].cutId]: motion };

    const kfSpec = buildTimelineCameraKeyframes(cuts[0].cutCode, cuts[0].durationMs, 30, motion);
    expect(
      kfSpec.keyframes.find((k) => k.channel === "scale" && k.timeMs === 0)?.value,
    ).toBeCloseTo(motion.start.zoom * 100, 1);
    expect(
      kfSpec.keyframes.find((k) => k.channel === "scale" && k.timeMs === cuts[0].durationMs)?.value,
    ).toBeCloseTo(motion.end.zoom * 100, 1);

    // CSV: single BOM, all formula prefixes, RFC-4180 quotes/commas, local paths stripped
    const leakyCuts = cuts.map((c, idx) =>
      idx === 0
        ? {
            ...c,
            directionNotes:
              '="a,b", /Users/alice/secret.png /home/bob/a.mp4 C:\\work\\b.mov file:///tmp/c.json',
          }
        : c,
    );
    const csv = exportAnimaticCameraCsv(leakyCuts, cutsById, 30);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.split("\uFEFF")).toHaveLength(2);
    expect(csv).toContain('"\'=""a,b""');
    expect(csv).not.toContain("/Users/alice");
    expect(csv).not.toContain("/home/bob");
    expect(csv).not.toContain("C:\\work");
    expect(csv).not.toContain("file:///tmp");
    for (const prefix of ["=", "+", "-", "@", "\t", "\r", "  ="]) {
      expect(sanitizeCsvFormulaCell(`${prefix}CMD`)).toBe(`'${prefix}CMD`);
    }
    expect(sanitizeLocalAbsolutePaths("file:///etc/passwd /Users/dev/x.png")).not.toContain(
      "/Users/dev",
    );
    const md = exportAnimaticCameraMarkdown(leakyCuts, cutsById, 30);
    expect(md).not.toContain("/Users/alice");
    expect(md).not.toContain("file:///tmp");

    // Pre-parse JSON scanner exact boundaries
    const prefix = '{"s":"';
    const suffix = '"}';
    const padBytes = MAX_CAMERA_JSON_BYTES - utf8ByteLength(prefix) - utf8ByteLength(suffix);
    const okMb = `${prefix}${"あ".repeat(Math.floor(padBytes / 3))}${"a".repeat(padBytes % 3)}${suffix}`;
    expect(scanRawJsonSecurity(okMb).ok).toBe(true);
    expect(scanRawJsonSecurity(`${prefix}${"a".repeat(padBytes + 1)}${suffix}`).ok).toBe(false);
    expect(
      scanRawJsonSecurity(
        `${"[".repeat(MAX_CAMERA_JSON_DEPTH)}${"]".repeat(MAX_CAMERA_JSON_DEPTH)}`,
      ).ok,
    ).toBe(true);
    expect(
      scanRawJsonSecurity(
        `${"[".repeat(MAX_CAMERA_JSON_DEPTH + 1)}${"]".repeat(MAX_CAMERA_JSON_DEPTH + 1)}`,
      ).ok,
    ).toBe(false);
    expect(
      scanRawJsonSecurity(
        `[${Array(MAX_CAMERA_JSON_NODES - 1)
          .fill("0")
          .join(",")}]`,
      ).ok,
    ).toBe(true);
    expect(scanRawJsonSecurity(`[${Array(MAX_CAMERA_JSON_NODES).fill("0").join(",")}]`).ok).toBe(
      false,
    );
    expect(scanRawJsonSecurity('{"\\u005f\\u005fproto\\u005f\\u005f":{}}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"a\\u0000b":1}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"a":1,"\\u0061":2}').ok).toBe(false);
    expect(scanRawJsonSecurity('{"start":{"cx":0.5},"end":{"cx":0.6}}').ok).toBe(true);

    // Import policies: overwrite (protects built-in), rename, and >64 rejection
    const basePresetRes = createCustomCameraPreset([], {
      name: "共通パン",
      memo: "old",
      motion: createDefaultAnimaticCameraMotion(),
    });
    if (!basePresetRes.ok) throw new Error("Failed preset seed");
    const pack = exportAnimaticCameraPackJson(cutsById, [{ ...basePresetRes.preset, memo: "new" }]);
    const overwritten = importAnimaticCameraPackJson(
      pack,
      {},
      basePresetRes.customPresets,
      "overwrite",
    );
    expect(overwritten.ok && overwritten.overwrittenPresetCount).toBe(1);
    expect(overwritten.ok && overwritten.customPresets[0].memo).toBe("new");

    const renamed = importAnimaticCameraPackJson(pack, {}, basePresetRes.customPresets, "rename");
    expect(renamed.ok && renamed.renamedPresetCount).toBe(1);
    expect(renamed.ok && renamed.customPresets).toHaveLength(2);

    const full64 = Array.from({ length: MAX_CUSTOM_CAMERA_PRESETS }, (_, i) => ({
      id: `p-${i}`,
      name: `P${i}`,
      memo: "",
      favorite: false,
      builtin: false,
      motion: createDefaultAnimaticCameraMotion(),
      updatedAt: "2026-01-01T00:00:00.000Z",
    }));
    const over64Pack = exportAnimaticCameraPackJson({}, [
      {
        id: "overflow",
        name: "あふれ",
        memo: "",
        favorite: false,
        builtin: false,
        motion: createDefaultAnimaticCameraMotion(),
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    expect(importAnimaticCameraPackJson(over64Pack, {}, full64, "skip").ok).toBe(false);
  });

  it("シナリオ5: IME/e.repeat抑止・LIFO Esc・クリップボード失敗通知・blob猶予解放＆アンマウント回収・両テーマ規約", async () => {
    const cuts = createDefaultStoryboardCuts();
    const onSavePreset = vi.fn(() => true);
    const onClose = vi.fn();
    const onNotify = vi.fn();

    // LIFO Escape closes panel before behind modal (behind modal registered FIRST)
    const behind = vi.fn();
    const unregBehind = registerModalEscapeHandler(behind);
    const r = createRoot(container as unknown as Element);
    root = r;
    await act(async () => {
      r.render(
        createElement(
          StrictMode,
          null,
          createElement(AnimaticCameraPanel, {
            open: true,
            cuts,
            activeCut: cuts[0],
            cutsById: {},
            motion: createDefaultAnimaticCameraMotion(),
            customPresets: [],
            fps: 30,
            displayMode: "stage",
            canUndo: false,
            canRedo: false,
            undoCount: 0,
            storageWarning: null,
            onClose,
            onChangeDisplayMode: () => {},
            onUpdateMotion: () => true,
            onToggleLock: () => {},
            onResetCut: () => {},
            onApplyPreset: () => {},
            onSaveCustomPreset: onSavePreset,
            onDeleteCustomPreset: () => {},
            onToggleFavoritePreset: () => {},
            onUndo: () => {},
            onRedo: () => {},
            onImportPackJson: () => true,
            onNotify,
          }),
        ),
      );
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    invokeTopModalEscapeHandler();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
    unregBehind();

    // IME (isComposing & keyCode===229) and e.repeat block Enter save
    await act(async () => {
      mustTestId(doc, "animatic-cam-tab-presets").click();
    });
    const nameInput = mustTestId(doc, "animatic-cam-preset-name-input");
    await act(async () => {
      fireReactProp(nameInput, "onChange", { target: { value: "新ワーク" } });
      fireReactProp(nameInput, "onKeyDown", { key: "Enter", isComposing: true });
      fireReactProp(nameInput, "onKeyDown", { key: "Enter", keyCode: 229 });
      fireReactProp(nameInput, "onKeyDown", { key: "Enter", repeat: true });
    });
    expect(onSavePreset).not.toHaveBeenCalled();

    // Clipboard reject emits error notification & blob URL is delayed-revoked then cleaned on unmount
    await act(async () => {
      mustTestId(doc, "animatic-cam-tab-export").click();
    });
    clipboardMock.writeText.mockRejectedValueOnce(new Error("denied"));
    await act(async () => {
      mustTestId(doc, "animatic-cam-export-copy-btn").click();
    });
    expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));

    await act(async () => {
      mustTestId(doc, "animatic-cam-export-download-btn").click();
    });
    expect(createdCount).toBe(1);
    expect(revokedUrls).toHaveLength(0); // NOT synchronously revoked!
    expect(win.activeTimerCount).toBeGreaterThanOrEqual(1);

    await act(async () => {
      r.unmount();
      root = null;
    });
    expect(revokedUrls).toEqual(["blob:test-cam-1"]);
    expect(win.activeTimerCount).toBe(0);

    // Theme tokens defined in BOTH :root and [data-theme="light"] + zero forbidden literals
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const darkBlock = themeCss.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const lightBlock = themeCss.match(/\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const darkVars = new Set(
      Array.from(darkBlock.matchAll(/(--[a-z0-9-]+)\s*:/g)).map((m) => m[1]),
    );
    const lightVars = new Set(
      Array.from(lightBlock.matchAll(/(--[a-z0-9-]+)\s*:/g)).map((m) => m[1]),
    );
    for (const rel of [
      "src/features/storyboard/AnimaticCameraOverlay.tsx",
      "src/features/storyboard/AnimaticCameraPanel.tsx",
      "src/features/storyboard/StoryboardAnimaticMonitor.tsx",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src).not.toContain("rgba(");
      expect(src).not.toContain("text-white");
      expect(src).not.toContain("--text-muted");
      expect(src).not.toContain("--tone-red-");
      expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
      expect(src).not.toMatch(/disabled:opacity-\d+/);
      for (const m of src.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
        expect(darkVars.has(m[1]), `${rel} missing ${m[1]} in :root`).toBe(true);
        expect(lightVars.has(m[1]), `${rel} missing ${m[1]} in light theme`).toBe(true);
      }
    }
    const monitorSrc = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/StoryboardAnimaticMonitor.tsx"),
      "utf8",
    );
    expect((monitorSrc.match(/重複時の扱い/g) ?? []).length).toBe(1);
  });
});
