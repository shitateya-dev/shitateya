import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { RotoMatteStudioPanel } from "../features/keying/RotoMatteStudioPanel";
import {
  advancePlaybackTimeMs,
  createDefaultRotoMatteState,
  evaluateLayerPointsAtTime,
  evaluateRotoMatteGrid,
  exportRotoMatteCsv,
  exportRotoMatteMarkdown,
  exportRotoMatteSvg,
  getUtf8ByteLength,
  parseRotoMattePackJson,
  parseStrictRotoJson,
  ROTO_MATTE_LIMITS,
  ROTO_MATTE_PRESETS,
  ROTO_SINGLE_PACK_JSON_LIMITS,
  ROTO_STORAGE_JSON_LIMITS,
  type RotoMatteLayer,
  type RotoMatteState,
  type RotoPoint,
  sanitizeCsvCell,
  serializeRotoMattePackJson,
  validateRotoPolygon,
} from "../features/keying/rotoMatteEngine";
import {
  createRotoMatteStore,
  normalizeScopeIds,
  ROTO_MATTE_STORAGE_KEY,
  ROTO_MATTE_STORAGE_SCHEMA,
  ROTO_MATTE_STORAGE_VERSION,
  type RotoMatteStorageLike,
} from "../features/keying/rotoMatteStore";

// ---------------------------------------------------------------------------
// Zero-dependency MiniDoc DOM harness for real React 19 createRoot + StrictMode
// ---------------------------------------------------------------------------

class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDoc | null = null;
  // biome-ignore lint/suspicious/noExplicitAny: minimal DOM listener table
  private listeners = new Map<string, Array<(ev: any) => void>>();

  constructor(nodeType: number, nodeName: string, doc: MiniDoc | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v && this.ownerDocument) {
      this.appendChild(new MiniText(String(v), this.ownerDocument));
    }
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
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
  // biome-ignore lint/suspicious/noExplicitAny: minimal DOM listener
  addEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  // biome-ignore lint/suspicious/noExplicitAny: minimal DOM listener
  removeEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  // biome-ignore lint/suspicious/noExplicitAny: minimal DOM event dispatch
  dispatchEvent(ev: any): boolean {
    if (!ev.target) ev.target = this;
    let cur: MiniNode | null = this;
    while (cur) {
      ev.currentTarget = cur;
      const list = cur.listeners.get(ev.type);
      if (list) {
        for (const fn of [...list]) fn(ev);
      }
      if (!ev.bubbles || ev.cancelBubble) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
  getListenerCount(type?: string): number {
    if (type) return this.listeners.get(type)?.length ?? 0;
    let total = 0;
    for (const arr of this.listeners.values()) total += arr.length;
    return total;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, doc: MiniDoc) {
    super(3, "#text", doc);
    this.data = text;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = String(v);
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = String(v);
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string | null;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  selected = false;
  multiple = false;
  disabled = false;
  files: File[] | null = null;
  href = "";
  download = "";
  clickedCount = 0;
  captureCalls: number[] = [];
  releaseCalls: number[] = [];
  rect = { left: 0, top: 0, width: 320, height: 180, right: 320, bottom: 180 };

  get options(): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement && node.tagName === "OPTION") out.push(node);
      for (const c of node.childNodes) walk(c);
    };
    walk(this);
    return out;
  }

  constructor(tag: string, doc: MiniDoc, ns: string | null = null) {
    super(1, ns ? tag : tag.toUpperCase(), doc);
    this.tagName = ns ? tag : tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const str = String(val);
    this.attributes.set(name, str);
    if (name === "value") this.value = str;
    if (name === "disabled") this.disabled = true;
    if (name === "href") this.href = str;
    if (name === "download") this.download = str;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(v: string) {
    this.attributes.set("class", String(v));
  }
  getBoundingClientRect() {
    return this.rect;
  }
  setPointerCapture(id: number) {
    this.captureCalls.push(id);
  }
  releasePointerCapture(id: number) {
    this.releaseCalls.push(id);
  }
  click() {
    this.clickedCount += 1;
    if (this.ownerDocument?.onAnchorClick && this.tagName === "A") {
      this.ownerDocument.onAnchorClick(this);
    }
    const ev = makeMiniEvent("click", { bubbles: true, cancelable: true });
    this.dispatchEvent(ev);
  }
  querySelectorAll(pred: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement && pred(node)) out.push(node);
      for (const c of node.childNodes) walk(c);
    };
    walk(this);
    return out;
  }
  findByTestId(id: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("data-testid") === id)[0] ?? null;
  }
  findAllByRole(role: string): MiniElement[] {
    return this.querySelectorAll((el) => el.getAttribute("role") === role);
  }
}

class MiniDoc extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown;
  hidden = false;
  onAnchorClick?: (el: MiniElement) => void;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.activeElement = this.body;
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
}

// biome-ignore lint/suspicious/noExplicitAny: lightweight synthetic event
function makeMiniEvent(type: string, extra: Record<string, any> = {}): any {
  const ev = {
    type,
    bubbles: extra.bubbles ?? true,
    cancelable: extra.cancelable ?? true,
    defaultPrevented: false,
    cancelBubble: false,
    target: null as MiniNode | null,
    currentTarget: null as MiniNode | null,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      ev.cancelBubble = true;
    },
    stopImmediatePropagation() {
      ev.cancelBubble = true;
    },
    ...extra,
  };
  return ev;
}

async function flushReact() {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
}

function mustFind(container: MiniElement, testId: string): MiniElement {
  const el = container.findByTestId(testId);
  if (!el) throw new Error(`Expected element with data-testid="${testId}"`);
  return el;
}

function setReactInputValue(el: MiniElement, nextValue: string) {
  const prevValue = el.value;
  el.value = nextValue;
  el.setAttribute("value", nextValue);
  // biome-ignore lint/suspicious/noExplicitAny: React 19 internal value tracker on MiniElement
  const anyEl = el as any;
  if (anyEl._valueTracker && typeof anyEl._valueTracker.setValue === "function") {
    anyEl._valueTracker.setValue(prevValue);
  }
  const propsKey = Object.keys(anyEl).find((k) => k.startsWith("__reactProps$"));
  if (propsKey && typeof anyEl[propsKey]?.onChange === "function") {
    anyEl[propsKey].onChange({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
    return;
  }
  el.dispatchEvent(makeMiniEvent("input", { bubbles: true, target: el }));
  el.dispatchEvent(makeMiniEvent("change", { bubbles: true, target: el }));
}

function createMemoryStorage(): RotoMatteStorageLike & {
  data: Map<string, string>;
  setItemCalls: number;
  removeItemCalls: number;
  throwOnGet: boolean;
  throwOnSet: boolean;
} {
  const data = new Map<string, string>();
  const api = {
    data,
    setItemCalls: 0,
    removeItemCalls: 0,
    throwOnGet: false,
    throwOnSet: false,
    getItem(k: string) {
      if (api.throwOnGet) throw new Error("storage get failed");
      return data.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      api.setItemCalls += 1;
      if (api.throwOnSet) throw new Error("quota exceeded");
      data.set(k, v);
    },
    removeItem(k: string) {
      api.removeItemCalls += 1;
      data.delete(k);
    },
  };
  return api;
}

async function mountPanelHarness(
  props: Parameters<typeof RotoMatteStudioPanel>[0],
  options?: { strictMode?: boolean },
) {
  const doc = new MiniDoc();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  let rafId = 0;
  const rafQueue = new Map<number, (ts: number) => void>();
  const canceledRafIds: number[] = [];
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let throwOnCreateUrl = false;
  let urlSeq = 0;

  const win = {
    document: doc,
    Event: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
    PointerEvent: class {},
    HTMLIFrameElement: class {},
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchBlur() {
      for (const fn of [...(winListeners.get("blur") ?? [])]) fn(makeMiniEvent("blur"));
    },
    getListenerCount(type: string) {
      return winListeners.get(type)?.length ?? 0;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  doc.defaultView = win;

  const prevGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    Element: globalThis.Element,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    URL: globalThis.URL,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT,
  };

  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "Element", { value: MiniElement, configurable: true });
  Object.defineProperty(globalThis, "Node", { value: MiniNode, configurable: true });
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: (cb: (ts: number) => void) => {
      const id = ++rafId;
      rafQueue.set(id, cb);
      return id;
    },
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    configurable: true,
    value: (id: number) => {
      canceledRafIds.push(id);
      rafQueue.delete(id);
    },
  });
  Object.defineProperty(globalThis, "URL", {
    configurable: true,
    value: {
      createObjectURL: () => {
        if (throwOnCreateUrl) throw new Error("createObjectURL failed");
        const url = `blob:roto-test-${++urlSeq}`;
        createdUrls.push(url);
        return url;
      },
      revokeObjectURL: (url: string) => {
        revokedUrls.push(url);
      },
    },
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as HTMLElement);

  const renderProps = async (nextProps: Parameters<typeof RotoMatteStudioPanel>[0]) => {
    const node = options?.strictMode
      ? createElement(StrictMode, null, createElement(RotoMatteStudioPanel, nextProps))
      : createElement(RotoMatteStudioPanel, nextProps);
    root.render(node);
    await flushReact();
    await flushReact();
  };

  await renderProps(props);

  return {
    doc,
    win,
    container,
    rafQueue,
    canceledRafIds,
    createdUrls,
    revokedUrls,
    setThrowOnCreateUrl(flag: boolean) {
      throwOnCreateUrl = flag;
    },
    stepRaf(timestampMs: number) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(timestampMs);
    },
    rerender: renderProps,
    async unmount() {
      root.unmount();
      await flushReact();
      Object.defineProperty(globalThis, "document", {
        value: prevGlobals.document,
        configurable: true,
      });
      Object.defineProperty(globalThis, "window", {
        value: prevGlobals.window,
        configurable: true,
      });
      Object.defineProperty(globalThis, "HTMLElement", {
        value: prevGlobals.HTMLElement,
        configurable: true,
      });
      Object.defineProperty(globalThis, "Element", {
        value: prevGlobals.Element,
        configurable: true,
      });
      Object.defineProperty(globalThis, "Node", { value: prevGlobals.Node, configurable: true });
      Object.defineProperty(globalThis, "requestAnimationFrame", {
        value: prevGlobals.requestAnimationFrame,
        configurable: true,
      });
      Object.defineProperty(globalThis, "cancelAnimationFrame", {
        value: prevGlobals.cancelAnimationFrame,
        configurable: true,
      });
      Object.defineProperty(globalThis, "URL", { value: prevGlobals.URL, configurable: true });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
        prevGlobals.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

function makeRect(x0: number, y0: number, x1: number, y1: number): RotoPoint[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function makeLayer(overrides: Partial<RotoMatteLayer>): RotoMatteLayer {
  return {
    id: "l_1",
    name: "テスト層",
    kind: "garbage",
    enabled: true,
    locked: false,
    inverted: false,
    featherPx: 0,
    expansionPx: 0,
    opacity: 100,
    keyframes: [{ id: "kf_1", timeMs: 0, easing: "linear", points: makeRect(0.2, 0.2, 0.8, 0.8) }],
    ...overrides,
  };
}

describe("Issue #1289: ロトスコープ・ガベージマット＆ホールドアウトマスク編集スタジオ", () => {
  afterEach(() => {
    vi.useRealTimers();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  it("シナリオ 1: ガベージ減算→ホールドアウト加算優先・反転・不透明度・ぼかし・収縮拡張・異常入力ガード", () => {
    const w = 20;
    const h = 20;
    const base = new Float32Array(w * h).fill(1);

    const garbage = makeLayer({
      id: "g1",
      kind: "garbage",
      keyframes: [{ id: "kg", timeMs: 0, easing: "linear", points: makeRect(0.1, 0.1, 0.9, 0.9) }],
    });
    const holdout = makeLayer({
      id: "h1",
      kind: "holdout",
      keyframes: [
        { id: "kh", timeMs: 0, easing: "linear", points: makeRect(0.35, 0.35, 0.65, 0.65) },
      ],
    });

    // Garbage + Holdout overlap on baseAlpha=1: holdout wins AND protectedRatio > 0
    const res = evaluateRotoMatteGrid(w, h, base, [holdout, garbage], 0);
    const centerIdx = 10 * w + 10;
    const outerGarbageIdx = 4 * w + 4;
    expect(res.finalAlpha[centerIdx]).toBeCloseTo(1, 5);
    expect(res.finalAlpha[outerGarbageIdx]).toBeCloseTo(0, 5);
    expect(res.stats.excludedRatio).toBeGreaterThan(0);
    expect(res.stats.protectedRatio).toBeGreaterThan(0);

    // Disabled layer has no effect
    const disabledRes = evaluateRotoMatteGrid(w, h, base, [{ ...garbage, enabled: false }], 0);
    expect(disabledRes.stats.excludedRatio).toBe(0);
    expect(disabledRes.stats.meanAlpha).toBeCloseTo(1, 5);

    // Inverted garbage cuts outside instead of inside
    const invRes = evaluateRotoMatteGrid(w, h, base, [{ ...garbage, inverted: true }], 0);
    expect(invRes.finalAlpha[centerIdx]).toBeCloseTo(1, 5);
    expect(invRes.finalAlpha[0]).toBeCloseTo(0, 5);

    // Opacity 50% halves garbage subtraction
    const halfOp = evaluateRotoMatteGrid(w, h, base, [{ ...garbage, opacity: 50 }], 0);
    expect(halfOp.finalAlpha[centerIdx]).toBeCloseTo(0.5, 5);

    // Feather creates intermediate alpha band
    const feathered = evaluateRotoMatteGrid(w, h, base, [{ ...garbage, featherPx: 48 }], 0);
    const intermediateCount = Array.from(feathered.finalAlpha).filter(
      (a) => a > 0.05 && a < 0.95,
    ).length;
    expect(intermediateCount).toBeGreaterThan(0);

    // Expansion +32 enlarges excluded region compared to -32
    const shrunk = evaluateRotoMatteGrid(w, h, base, [{ ...garbage, expansionPx: -32 }], 0);
    const expanded = evaluateRotoMatteGrid(w, h, base, [{ ...garbage, expansionPx: 32 }], 0);
    expect(expanded.stats.excludedRatio).toBeGreaterThan(shrunk.stats.excludedRatio);

    // Invalid grid sizes / short array / oversized / NaN baseAlpha
    expect(evaluateRotoMatteGrid(0, 10, base, [garbage], 0).stats.totalPixels).toBe(0);
    expect(
      evaluateRotoMatteGrid(10, 10, new Float32Array(10), [garbage], 0).stats.totalPixels,
    ).toBe(0);
    expect(
      evaluateRotoMatteGrid(1000, 1000, new Float32Array(1), [garbage], 0).stats.totalPixels,
    ).toBe(0);
    const nanBase = new Float32Array(4).fill(Number.NaN);
    expect(evaluateRotoMatteGrid(2, 2, nanBase, [], 0).stats.meanAlpha).toBe(0);
  });

  it("シナリオ 2: 多角形検証（自己交差・T字接触・潰れ・重複・範囲外・非有限）と実 DOM ドラッグ中断・ロック解除", async () => {
    // Hourglass self-intersection
    expect(
      validateRotoPolygon([
        { x: 0.2, y: 0.2 },
        { x: 0.8, y: 0.8 },
        { x: 0.8, y: 0.2 },
        { x: 0.2, y: 0.8 },
      ]).ok,
    ).toBe(false);
    // Degenerate collinear
    expect(
      validateRotoPolygon([
        { x: 0.1, y: 0.1 },
        { x: 0.5, y: 0.5 },
        { x: 0.9, y: 0.9 },
      ]).ok,
    ).toBe(false);
    // T-junction touching
    expect(
      validateRotoPolygon([
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.9, y: 0.9 },
        { x: 0.5, y: 0.1 },
        { x: 0.1, y: 0.9 },
      ]).ok,
    ).toBe(false);
    // Duplicate vertex
    expect(
      validateRotoPolygon([
        { x: 0.1, y: 0.1 },
        { x: 0.10005, y: 0.1 },
        { x: 0.5, y: 0.8 },
      ]).ok,
    ).toBe(false);
    // Out-of-bounds / NaN / <3 / >16
    expect(validateRotoPolygon(makeRect(-0.1, 0.1, 0.5, 0.5)).ok).toBe(false);
    expect(validateRotoPolygon(makeRect(0.1, 0.1, 1.2, 0.5)).ok).toBe(false);
    expect(
      validateRotoPolygon([
        { x: Number.NaN, y: 0.1 },
        { x: 0.5, y: 0.1 },
        { x: 0.5, y: 0.5 },
      ]).ok,
    ).toBe(false);
    expect(
      validateRotoPolygon([
        { x: 0.1, y: 0.1 },
        { x: 0.5, y: 0.5 },
      ]).ok,
    ).toBe(false);
    const seventeen = Array.from({ length: 17 }, (_, i) => {
      const a = (i / 17) * Math.PI * 2;
      return { x: 0.5 + Math.cos(a) * 0.3, y: 0.5 + Math.sin(a) * 0.3 };
    });
    expect(validateRotoPolygon(seventeen).ok).toBe(false);

    // Real DOM + StrictMode drag commit, cancel paths, invalid input draft & lock/unlock
    const storage = createMemoryStorage();
    const store = createRotoMatteStore(storage);
    store.addLayer("p1", "c1", "garbage");
    const layerId = store.getState("p1", "c1").state.layers[0].id;
    const initialPastLen = store.getState("p1", "c1").past.length;
    const initialPt0 = { ...store.getState("p1", "c1").state.layers[0].keyframes[0].points[0] };

    const harness = await mountPanelHarness(
      { projectId: "p1", clipId: "c1", defaultOpen: true, store },
      { strictMode: true },
    );
    try {
      const svg = mustFind(harness.container, "roto-preview-svg");
      const handle0 = mustFind(harness.container, "roto-vertex-handle-0");

      // Normal drag commit adds exactly 1 Undo step
      handle0.dispatchEvent(
        makeMiniEvent("pointerdown", { pointerId: 1, clientX: 20, clientY: 10, bubbles: true }),
      );
      await flushReact();
      svg.dispatchEvent(
        makeMiniEvent("pointermove", { pointerId: 1, clientX: 48, clientY: 27, bubbles: true }),
      );
      await flushReact();
      svg.dispatchEvent(
        makeMiniEvent("pointerup", { pointerId: 1, clientX: 48, clientY: 27, bubbles: true }),
      );
      await flushReact();
      expect(store.getState("p1", "c1").past.length).toBe(initialPastLen + 1);
      const committedPt0 = {
        ...store.getState("p1", "c1").state.layers[0].keyframes[0].points[0],
      };
      expect(committedPt0.x).not.toBeCloseTo(initialPt0.x, 3);

      // Interruptions must discard draft and keep Undo count unchanged
      for (const cancelKind of ["Escape", "pointercancel", "lostpointercapture", "blur"] as const) {
        const h0 = mustFind(harness.container, "roto-vertex-handle-0");
        const beforePast = store.getState("p1", "c1").past.length;
        h0.dispatchEvent(
          makeMiniEvent("pointerdown", { pointerId: 2, clientX: 48, clientY: 27, bubbles: true }),
        );
        await flushReact();
        svg.dispatchEvent(
          makeMiniEvent("pointermove", { pointerId: 2, clientX: 120, clientY: 90, bubbles: true }),
        );
        await flushReact();
        if (cancelKind === "Escape") {
          expect(invokeTopModalEscapeHandler()).toBe(true);
        } else if (cancelKind === "blur") {
          harness.win.dispatchBlur();
        } else {
          svg.dispatchEvent(makeMiniEvent(cancelKind, { pointerId: 2, bubbles: true }));
        }
        await flushReact();
        svg.dispatchEvent(
          makeMiniEvent("pointerup", { pointerId: 2, clientX: 120, clientY: 90, bubbles: true }),
        );
        await flushReact();
        expect(store.getState("p1", "c1").past.length).toBe(beforePast);
        expect(store.getState("p1", "c1").state.layers[0].keyframes[0].points[0].x).toBeCloseTo(
          committedPt0.x,
          4,
        );
      }

      // Invalid/out-of-bounds drag pointerup rejects without changing points or Undo history
      const beforeInvalidPast = store.getState("p1", "c1").past.length;
      const hInvalid = mustFind(harness.container, "roto-vertex-handle-0");
      hInvalid.dispatchEvent(
        makeMiniEvent("pointerdown", { pointerId: 3, clientX: 48, clientY: 27, bubbles: true }),
      );
      await flushReact();
      svg.dispatchEvent(
        makeMiniEvent("pointermove", { pointerId: 3, clientX: 500, clientY: 300, bubbles: true }),
      );
      await flushReact();
      svg.dispatchEvent(
        makeMiniEvent("pointerup", { pointerId: 3, clientX: 500, clientY: 300, bubbles: true }),
      );
      await flushReact();
      expect(store.getState("p1", "c1").past.length).toBe(beforeInvalidPast);
      expect(store.getState("p1", "c1").state.layers[0].keyframes[0].points[0].x).toBeCloseTo(
        committedPt0.x,
        4,
      );
      expect(harness.container.findAllByRole("alert").length).toBe(1);

      // Empty vertex draft sets aria-invalid without corrupting store
      const xInput = mustFind(harness.container, "roto-vertex-x-0");
      setReactInputValue(xInput, "");
      await flushReact();
      expect(xInput.getAttribute("aria-invalid")).toBe("true");
      expect(store.getState("p1", "c1").state.layers[0].keyframes[0].points[0].x).toBeCloseTo(
        committedPt0.x,
        4,
      );
      // Restore valid value
      setReactInputValue(xInput, committedPt0.x.toFixed(3));
      await flushReact();

      // View mode switch visibly changes preview data-view-mode & rendered elements
      const viewAlpha = mustFind(harness.container, "roto-view-alpha");
      viewAlpha.click();
      await flushReact();
      expect(svg.getAttribute("data-view-mode")).toBe("alpha");
      const viewComp = mustFind(harness.container, "roto-view-composite");
      viewComp.click();
      await flushReact();
      expect(svg.getAttribute("data-view-mode")).toBe("composite");

      // Lock blocks edits/delete while unlock stays clickable
      const lockBtn = mustFind(harness.container, `roto-lock-${layerId}`);
      lockBtn.click();
      await flushReact();
      expect(store.getState("p1", "c1").state.layers[0].locked).toBe(true);
      expect(store.deleteLayer("p1", "c1", layerId).ok).toBe(false);
      expect(lockBtn.disabled).toBe(false);
      lockBtn.click();
      await flushReact();
      expect(store.getState("p1", "c1").state.layers[0].locked).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  it("シナリオ 3: キーフレーム補間（5 種・同一時刻混在・異頂点数 CCW）と rAF 再生制御", async () => {
    const rectA = makeRect(0.1, 0.1, 0.3, 0.3);
    const rectB = makeRect(0.5, 0.1, 0.7, 0.3);
    const rectC = makeRect(0.5, 0.5, 0.7, 0.7);

    // Easing midpoint comparison
    const evalMid = (easing: "linear" | "ease_in" | "ease_out" | "ease_in_out" | "hold") =>
      evaluateLayerPointsAtTime(
        makeLayer({
          keyframes: [
            { id: "a", timeMs: 0, easing, points: rectA },
            { id: "b", timeMs: 1000, easing: "linear", points: rectB },
          ],
        }),
        500,
      )[0].x;
    expect(evalMid("linear")).toBeCloseTo(0.3, 4);
    expect(evalMid("hold")).toBeCloseTo(0.1, 4);
    expect(evalMid("ease_in")).toBeLessThan(evalMid("linear"));
    expect(evalMid("ease_out")).toBeGreaterThan(evalMid("linear"));
    expect(evalMid("ease_in_out")).toBeCloseTo(0.3, 4);

    // Duplicate timestamp mixed group 1: [1000(hold, A), 1000(linear, B), 2000(linear, C)]
    const group1 = makeLayer({
      keyframes: [
        { id: "a", timeMs: 1000, easing: "hold", points: rectA },
        { id: "b", timeMs: 1000, easing: "linear", points: rectB },
        { id: "c", timeMs: 2000, easing: "linear", points: rectC },
      ],
    });
    expect(evaluateLayerPointsAtTime(group1, 1000)[0].y).toBeCloseTo(0.1, 4);
    expect(evaluateLayerPointsAtTime(group1, 1500)[0].y).toBeCloseTo(0.3, 4);

    // Duplicate timestamp mixed group 2: [1000(linear, A), 1000(hold, B), 2000(linear, C)]
    const group2 = makeLayer({
      keyframes: [
        { id: "a", timeMs: 1000, easing: "linear", points: rectA },
        { id: "b", timeMs: 1000, easing: "hold", points: rectB },
        { id: "c", timeMs: 2000, easing: "linear", points: rectC },
      ],
    });
    expect(evaluateLayerPointsAtTime(group2, 1000)[0].x).toBeCloseTo(0.5, 4);
    expect(evaluateLayerPointsAtTime(group2, 1500)[0].y).toBeCloseTo(0.1, 4);

    // Different vertex counts & reversed winding
    const tri = [
      { x: 0.2, y: 0.2 },
      { x: 0.4, y: 0.2 },
      { x: 0.3, y: 0.4 },
    ];
    const hexReversed = [
      { x: 0.5, y: 0.3 },
      { x: 0.45, y: 0.45 },
      { x: 0.55, y: 0.6 },
      { x: 0.75, y: 0.6 },
      { x: 0.8, y: 0.45 },
      { x: 0.7, y: 0.3 },
    ];
    const interp = evaluateLayerPointsAtTime(
      makeLayer({
        keyframes: [
          { id: "k1", timeMs: 0, easing: "linear", points: tri },
          { id: "k2", timeMs: 1000, easing: "linear", points: hexReversed },
        ],
      }),
      500,
    );
    expect(interp.length).toBe(6);
    expect(validateRotoPolygon(interp).ok).toBe(true);

    // Playback clamping dt in [0, 100] and looping
    expect(advancePlaybackTimeMs(200, -50, 2000)).toBe(200);
    expect(advancePlaybackTimeMs(200, 5000, 2000)).toBe(300);
    expect(advancePlaybackTimeMs(1950, 100, 2000)).toBe(50);

    // Real DOM rAF loop + document.hidden + visibilitychange + unmount cancellation
    const storage = createMemoryStorage();
    const store = createRotoMatteStore(storage);
    store.applyPreset("p1", "c1", "boom_mic_cut"); // has 0ms and 2000ms keyframes

    const harness = await mountPanelHarness(
      { projectId: "p1", clipId: "c1", defaultOpen: true, store },
      { strictMode: false },
    );
    try {
      const playBtn = mustFind(harness.container, "roto-play-toggle");
      playBtn.click();
      await flushReact();
      expect(harness.rafQueue.size).toBe(1);
      harness.stepRaf(1000);
      await flushReact();
      harness.stepRaf(6000); // dt=5000 clamped to 100ms
      await flushReact();
      expect(store.getState("p1", "c1").state.playheadMs).toBe(100);

      // Hidden tab stops playback
      harness.doc.hidden = true;
      harness.doc.dispatchEvent(makeMiniEvent("visibilitychange", { bubbles: false }));
      await flushReact();
      expect(harness.canceledRafIds.length).toBeGreaterThan(0);
      expect(harness.rafQueue.size).toBe(0);
    } finally {
      await harness.unmount();
    }
  });

  it("シナリオ 4: 6 プリセット・上限・確認モーダル・50 段 Undo/Redo・名前空間分離・隔離復旧・単一 role=alert", async () => {
    expect(ROTO_MATTE_PRESETS.length).toBe(6);
    const sigs = new Set<string>();
    for (const preset of ROTO_MATTE_PRESETS) {
      expect(preset.layers.length).toBeGreaterThan(0);
      for (const layer of preset.layers) {
        for (const kf of layer.keyframes) {
          expect(validateRotoPolygon(kf.points).ok).toBe(true);
        }
      }
      sigs.add(JSON.stringify(preset.layers.map((l) => [l.kind, l.keyframes[0].points])));
    }
    expect(sigs.size).toBe(6);

    // Delimiter collision immunity
    const ns1 = normalizeScopeIds("a:b", "c");
    const ns2 = normalizeScopeIds("a", "b:c");
    expect(ns1.scopeKey).not.toBe(ns2.scopeKey);

    // SSR null storage MUST NOT set hydrated=true
    const ssrStore = createRotoMatteStore(null);
    ssrStore.hydrateFromStorage();
    expect(ssrStore.isHydrated()).toBe(false);

    // Global corrupt read: non-destructive + refuses silent overwrite
    const corruptStorage = createMemoryStorage();
    corruptStorage.data.set(ROTO_MATTE_STORAGE_KEY, "{broken json");
    const corruptStore = createRotoMatteStore(corruptStorage);
    expect(corruptStore.getState("p1", "c1").globalCorrupted).toBe(true);
    expect(corruptStorage.setItemCalls).toBe(0);
    expect(corruptStorage.removeItemCalls).toBe(0);
    expect(corruptStore.addLayer("p1", "c1", "garbage").ok).toBe(false);
    expect(corruptStorage.data.get(ROTO_MATTE_STORAGE_KEY)).toBe("{broken json");

    // Scope-level quarantine isolates only broken scope
    const scopedStorage = createMemoryStorage();
    const goodScope = normalizeScopeIds("p1", "good").scopeKey;
    const badScope = normalizeScopeIds("p1", "bad").scopeKey;
    scopedStorage.data.set(
      ROTO_MATTE_STORAGE_KEY,
      JSON.stringify({
        schema: ROTO_MATTE_STORAGE_SCHEMA,
        version: ROTO_MATTE_STORAGE_VERSION,
        scopes: {
          [goodScope]: { state: createDefaultRotoMatteState() },
          [badScope]: { state: { bad: true } },
        },
      }),
    );
    const scopedStore = createRotoMatteStore(scopedStorage);
    expect(scopedStore.getState("p1", "good").quarantined).toBe(false);
    expect(scopedStore.getState("p1", "bad").quarantined).toBe(true);
    expect(scopedStore.getState("p1", "bad").quarantined).toBe(true); // double read

    // Must 1: quarantined scope blocks normal mutations until explicit releaseQuarantine
    expect(scopedStore.addLayer("p1", "bad", "garbage").ok).toBe(false);
    expect(scopedStore.applyPreset("p1", "bad", "boom_mic_cut").ok).toBe(false);
    expect(scopedStore.getState("p1", "bad").quarantined).toBe(true);

    // Sibling save preserves quarantined marker across reload into a fresh store
    expect(scopedStore.addLayer("p1", "good", "holdout").ok).toBe(true);
    const reloadedStore = createRotoMatteStore(scopedStorage);
    expect(reloadedStore.getState("p1", "good").state.layers.length).toBe(1);
    expect(reloadedStore.getState("p1", "bad").quarantined).toBe(true);

    // Must 2: right-continuous duplicate-timestamp editing updates tail entry
    const dupStore = createRotoMatteStore(createMemoryStorage());
    const dupState: RotoMatteState = {
      viewMode: "overlay",
      playheadMs: 1000,
      selectedLayerId: "dup_l",
      activePresetId: null,
      layers: [
        makeLayer({
          id: "dup_l",
          keyframes: [
            { id: "kf_a", timeMs: 1000, easing: "hold", points: makeRect(0.1, 0.1, 0.3, 0.3) },
            { id: "kf_b", timeMs: 1000, easing: "linear", points: makeRect(0.5, 0.5, 0.7, 0.7) },
          ],
        }),
      ],
    };
    expect(dupStore.replaceState("p_dup", "c_dup", dupState).ok).toBe(true);
    const editedPts = makeRect(0.2, 0.2, 0.4, 0.4);
    expect(dupStore.updateLayerPointsAtTime("p_dup", "c_dup", "dup_l", 1000, editedPts).ok).toBe(
      true,
    );
    const evalAfterEdit = evaluateLayerPointsAtTime(
      dupStore.getState("p_dup", "c_dup").state.layers[0],
      1000,
    );
    expect(evalAfterEdit[0].x).toBeCloseTo(0.2, 4);

    // Should 1: 8-vertex polygon renders P8 coordinate input (no slice(0,6) truncation)
    const octPts = Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return { x: 0.5 + Math.cos(a) * 0.3, y: 0.5 + Math.sin(a) * 0.3 };
    });
    expect(dupStore.updateLayerPointsAtTime("p_dup", "c_dup", "dup_l", 1000, octPts).ok).toBe(true);
    const octHarness = await mountPanelHarness(
      { projectId: "p_dup", clipId: "c_dup", defaultOpen: true, store: dupStore },
      { strictMode: false },
    );
    try {
      expect(octHarness.container.findByTestId("roto-vertex-x-7")).not.toBeNull();
    } finally {
      await octHarness.unmount();
    }

    // StrictMode + quarantined + local error => EXACTLY 1 role="alert" inside panel
    const qHarness = await mountPanelHarness(
      { projectId: "p1", clipId: "bad", defaultOpen: true, store: scopedStore },
      { strictMode: true },
    );
    try {
      expect(qHarness.container.findAllByRole("alert").length).toBe(1);
      // Trigger additional local import error; alert count MUST remain 1
      mustFind(qHarness.container, "roto-import-json-button").click();
      await flushReact();
      expect(qHarness.container.findAllByRole("alert").length).toBe(1);

      // Quarantine release confirmation modal (cancel keeps quarantine, confirm clears)
      mustFind(qHarness.container, "roto-release-quarantine-button").click();
      await flushReact();
      mustFind(qHarness.container, "roto-confirm-cancel").click();
      await flushReact();
      expect(scopedStore.getState("p1", "bad").quarantined).toBe(true);

      mustFind(qHarness.container, "roto-release-quarantine-button").click();
      await flushReact();
      mustFind(qHarness.container, "roto-confirm-ok").click();
      await flushReact();
      expect(scopedStore.getState("p1", "bad").quarantined).toBe(false);
    } finally {
      await qHarness.unmount();
    }

    // 50-step Undo/Redo + 12 layer cap + 3-point rollback on setItem throw
    const mem = createMemoryStorage();
    const s = createRotoMatteStore(mem);
    for (let i = 0; i < 12; i += 1) {
      expect(s.addLayer("p", "c", i % 2 === 0 ? "garbage" : "holdout").ok).toBe(true);
    }
    expect(s.addLayer("p", "c", "garbage").ok).toBe(false);
    const lId = s.getState("p", "c").state.layers[0].id;
    for (let i = 1; i < 32; i += 1) {
      expect(
        s.upsertLayerKeyframe("p", "c", lId, i * 100, "linear", makeRect(0.2, 0.2, 0.6, 0.6)).ok,
      ).toBe(true);
    }
    expect(
      s.upsertLayerKeyframe("p", "c", lId, 9999, "linear", makeRect(0.2, 0.2, 0.6, 0.6)).ok,
    ).toBe(false);

    // Push past 50 steps and verify cap + redo clear
    for (let i = 0; i < 20; i += 1) {
      s.updateLayerProps("p", "c", lId, { featherPx: i });
    }
    expect(s.getState("p", "c").past.length).toBe(ROTO_MATTE_LIMITS.maxHistorySteps);
    expect(s.undo("p", "c").ok).toBe(true);
    expect(s.getState("p", "c").future.length).toBe(1);
    s.updateLayerProps("p", "c", lId, { opacity: 80 });
    expect(s.getState("p", "c").future.length).toBe(0);

    // 3-point rollback when storage write throws (state + past + future)
    const beforeSnap = s.getState("p", "c").state;
    const beforePastLen = s.getState("p", "c").past.length;
    const beforeFutureLen = s.getState("p", "c").future.length;
    mem.throwOnSet = true;
    const failed = s.updateLayerProps("p", "c", lId, { opacity: 25 });
    expect(failed.ok).toBe(false);
    expect(s.getState("p", "c").state.layers[0].opacity).toBe(beforeSnap.layers[0].opacity);
    expect(s.getState("p", "c").past.length).toBe(beforePastLen);
    expect(s.getState("p", "c").future.length).toBe(beforeFutureLen);
    mem.throwOnSet = false;

    // Delete confirm modal double-click guard
    const delHarness = await mountPanelHarness(
      { projectId: "p", clipId: "c", defaultOpen: true, store: s },
      { strictMode: false },
    );
    try {
      const beforeCount = s.getState("p", "c").state.layers.length;
      mustFind(delHarness.container, `roto-delete-${lId}`).click();
      await flushReact();
      const okBtn = mustFind(delHarness.container, "roto-confirm-ok");
      okBtn.click();
      okBtn.click(); // synchronous double-click
      await flushReact();
      expect(s.getState("p", "c").state.layers.length).toBe(beforeCount - 1);
    } finally {
      await delHarness.unmount();
    }
  });

  it("シナリオ 5: 4 形式書き出し・厳格 JSON 上限分離・FileReader 競合・blob 回収・LIFO Escape・修飾キー保護", async () => {
    const baseState: RotoMatteState = {
      viewMode: "overlay",
      playheadMs: 0,
      selectedLayerId: "l1",
      activePresetId: "boom_mic_cut",
      layers: [
        makeLayer({
          id: "l1",
          name: "file:///Users/alice/clip.mp4 v1.0 1/2 <tag>",
        }),
      ],
    };
    const jsonText = serializeRotoMattePackJson(baseState);
    const parsedBack = parseRotoMattePackJson(jsonText);
    expect(parsedBack.ok).toBe(true);

    // CSV single BOM, formula neutralization (incl NBSP/fullwidth/BOM/\t/\r), path strip preserving v1.0 1/2
    const stats = evaluateRotoMatteGrid(
      8,
      8,
      new Float32Array(64).fill(1),
      baseState.layers,
      0,
    ).stats;
    const csv = exportRotoMatteCsv(baseState, stats);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.startsWith("\uFEFF\uFEFF")).toBe(false);
    expect(csv).toContain("v1.0");
    expect(csv).toContain("1/2");
    expect(csv).not.toContain("/Users/alice");
    expect(sanitizeCsvCell(" \u00A0\u3000\uFEFF=CMD()")).toMatch(/^"'/);
    expect(sanitizeCsvCell("\tfoo")).toMatch(/^"'/);
    expect(sanitizeCsvCell("\rfoo")).toMatch(/^"'/);

    // Markdown strip-then-single-escape, BOM scheme neutralization, NaN -> —
    const md = exportRotoMatteMarkdown(
      {
        ...baseState,
        layers: [makeLayer({ name: "j\uFEFFavascript:alert(1) /Users/bob/a.png\nline2" })],
      },
      { ...stats, finalOpaqueRatio: Number.NaN },
    );
    expect(md).not.toContain("NaN");
    expect(md).toContain("—");
    expect(md).not.toContain("/Users/bob");
    expect(md.toLowerCase()).not.toContain("javascript:");
    expect(md).toContain("危険スキーム除外");

    // SVG 0-layer valid empty SVG + HEX only + XML escaping
    const emptySvg = exportRotoMatteSvg(createDefaultRotoMatteState());
    expect(emptySvg).toContain("<svg");
    expect(emptySvg).not.toContain("var(--");
    expect(emptySvg).not.toContain("NaN");
    const svg = exportRotoMatteSvg(baseState);
    expect(svg).toContain("&lt;tag&gt;");
    expect(svg).not.toContain("var(--");

    // Strict JSON limits & forbidden inputs
    const padOk = `{"a":"${"x".repeat(ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes - 8)}"}`;
    expect(getUtf8ByteLength(padOk)).toBe(ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes);
    expect(parseStrictRotoJson(padOk, ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(true);
    const padBad = `{"a":"${"あ".repeat(Math.floor(ROTO_SINGLE_PACK_JSON_LIMITS.maxUtf8Bytes / 3) + 1)}"}`;
    expect(parseStrictRotoJson(padBad, ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);

    // Depth 16 accepted / 17 rejected
    expect(
      parseStrictRotoJson(`${"[".repeat(16)}1${"]".repeat(16)}`, ROTO_SINGLE_PACK_JSON_LIMITS).ok,
    ).toBe(true);
    expect(
      parseStrictRotoJson(`${"[".repeat(17)}1${"]".repeat(17)}`, ROTO_SINGLE_PACK_JSON_LIMITS).ok,
    ).toBe(false);

    // Real executed node & storage byte limits + overflow float
    const singleOkNodes = `[${"0,".repeat(9_998)}0]`; // 1 array + 9,999 elements = 10,000 nodes
    const singleBadNodes = `[${"0,".repeat(9_999)}0]`; // 10,001 nodes
    expect(parseStrictRotoJson(singleOkNodes, ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(true);
    expect(parseStrictRotoJson(singleBadNodes, ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    const storageOkNodes = `[${"0,".repeat(99_998)}0]`; // 100,000 nodes
    const storageBadNodes = `[${"0,".repeat(99_999)}0]`; // 100,001 nodes
    expect(parseStrictRotoJson(storageOkNodes, ROTO_STORAGE_JSON_LIMITS).ok).toBe(true);
    expect(parseStrictRotoJson(storageBadNodes, ROTO_STORAGE_JSON_LIMITS).ok).toBe(false);
    const storage4MOk = `{"a":"${"x".repeat(ROTO_STORAGE_JSON_LIMITS.maxUtf8Bytes - 8)}"}`;
    const storage4MBad = `{"a":"${"x".repeat(ROTO_STORAGE_JSON_LIMITS.maxUtf8Bytes - 7)}"}`;
    expect(parseStrictRotoJson(storage4MOk, ROTO_STORAGE_JSON_LIMITS).ok).toBe(true);
    expect(parseStrictRotoJson(storage4MBad, ROTO_STORAGE_JSON_LIMITS).ok).toBe(false);
    expect(parseStrictRotoJson("1e309", ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);

    // Trailing comma, unclosed, extra trailing token, poisoned keys, dup decoded keys, ctrl/0x7F, lone surrogates, __quarantined
    expect(parseStrictRotoJson("[1,]", ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    expect(parseStrictRotoJson('{"a":1', ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    expect(parseStrictRotoJson("{} {}", ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    expect(parseStrictRotoJson('{"__proto__":1}', ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    expect(parseStrictRotoJson('{"a":1,"\\u0061":2}', ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    expect(parseStrictRotoJson('{"a":"\u007f"}', ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    expect(parseStrictRotoJson('{"a":"\\uD800"}', ROTO_SINGLE_PACK_JSON_LIMITS).ok).toBe(false);
    expect(
      parseStrictRotoJson(`{"a":"${String.fromCharCode(0xd800)}"}`, ROTO_SINGLE_PACK_JSON_LIMITS)
        .ok,
    ).toBe(false);
    expect(
      parseRotoMattePackJson(
        JSON.stringify({
          schema: "shitateya.roto-matte-pack",
          version: 1,
          __quarantined: true,
          state: createDefaultRotoMatteState(),
        }),
      ).ok,
    ).toBe(false);

    // Real DOM: FileReader races + external onabort + blob cleanup + LIFO Escape
    const readers: FakeFileReader[] = [];
    class FakeFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      aborted = false;
      constructor() {
        readers.push(this);
      }
      readAsText() {
        // controlled manually
      }
      abort() {
        this.aborted = true;
      }
    }
    const prevFR = globalThis.FileReader;
    Object.defineProperty(globalThis, "FileReader", { value: FakeFileReader, configurable: true });

    let parentClosed = 0;
    const unregisterParent = registerModalEscapeHandler(() => {
      parentClosed += 1;
    });
    const store = createRotoMatteStore(createMemoryStorage());
    const harness = await mountPanelHarness(
      { projectId: "p1", clipId: "c1", defaultOpen: true, store },
      { strictMode: false },
    );
    let unmountReader: FakeFileReader | undefined;
    try {
      const fileInput = mustFind(harness.container, "roto-import-file-input");

      // Pre-reject 1_048_577 B and 0 B without invoking FileReader
      fileInput.files = [{ size: 1_048_577, name: "big.json" } as unknown as File];
      fileInput.dispatchEvent(makeMiniEvent("change", { bubbles: true, target: fileInput }));
      await flushReact();
      expect(readers.length).toBe(0);
      expect(harness.container.findAllByRole("alert").length).toBe(1);

      fileInput.files = [{ size: 0, name: "empty.json" } as unknown as File];
      fileInput.dispatchEvent(makeMiniEvent("change", { bubbles: true, target: fileInput }));
      await flushReact();
      expect(readers.length).toBe(0);

      // Competing read aborts previous reader & ignores late onload
      fileInput.files = [{ size: 20, name: "a.json" } as unknown as File];
      fileInput.dispatchEvent(makeMiniEvent("change", { bubbles: true, target: fileInput }));
      fileInput.files = [{ size: 20, name: "b.json" } as unknown as File];
      fileInput.dispatchEvent(makeMiniEvent("change", { bubbles: true, target: fileInput }));
      expect(readers[0].aborted).toBe(true);
      readers[0].result = jsonText;
      readers[0].onload?.();
      await flushReact();
      expect(harness.container.findByTestId("roto-confirm-modal")).toBeNull();

      // External onabort notifies alert
      readers[1].onabort?.();
      await flushReact();
      expect(harness.container.findByTestId("roto-matte-alert")?.textContent).toContain("中断");

      // Blob download exception cleanup via try/finally
      harness.setThrowOnCreateUrl(false);
      harness.doc.onAnchorClick = () => {
        throw new Error("click fail");
      };
      mustFind(harness.container, "roto-export-json-button").click();
      await flushReact();
      expect(harness.createdUrls.length).toBe(1);
      expect(harness.revokedUrls.length).toBe(1);
      harness.doc.onAnchorClick = undefined;

      // LIFO Escape: confirm modal -> studio collapse -> parent drawer (zero double-close)
      setReactInputValue(mustFind(harness.container, "roto-import-textarea"), jsonText);
      await flushReact();
      mustFind(harness.container, "roto-import-json-button").click();
      await flushReact();
      expect(harness.container.findByTestId("roto-confirm-modal")).not.toBeNull();

      invokeTopModalEscapeHandler();
      await flushReact();
      expect(harness.container.findByTestId("roto-confirm-modal")).toBeNull();
      expect(parentClosed).toBe(0);

      invokeTopModalEscapeHandler();
      await flushReact();
      expect(
        harness.container.findByTestId("roto-matte-toggle")?.getAttribute("aria-expanded"),
      ).toBe("false");
      expect(parentClosed).toBe(0);

      invokeTopModalEscapeHandler();
      expect(parentClosed).toBe(1);

      // Ctrl+S / Alt+1 on studio button must NOT call preventDefault
      const toggle = mustFind(harness.container, "roto-matte-toggle");
      const ctrlS = makeMiniEvent("keydown", { key: "s", ctrlKey: true, bubbles: true });
      toggle.dispatchEvent(ctrlS);
      expect(ctrlS.defaultPrevented).toBe(false);
      const alt1 = makeMiniEvent("keydown", { key: "1", altKey: true, bubbles: true });
      toggle.dispatchEvent(alt1);
      expect(alt1.defaultPrevented).toBe(false);

      // FileReader boundary: exact 1_048_576 B accepted, scope switch & disabled abort active read
      toggle.click();
      await flushReact();
      const liveFileInput1 = mustFind(harness.container, "roto-import-file-input");
      const beforeCount = readers.length;
      liveFileInput1.files = [{ size: 1_048_576, name: "exact.json" } as unknown as File];
      liveFileInput1.dispatchEvent(
        makeMiniEvent("change", { bubbles: true, target: liveFileInput1 }),
      );
      await flushReact();
      expect(readers.length).toBe(beforeCount + 1);
      const exactReader = readers[readers.length - 1];
      await harness.rerender({ projectId: "p2", clipId: "c2", defaultOpen: true, store });
      expect(exactReader.aborted).toBe(true);

      const liveFileInput2 = mustFind(harness.container, "roto-import-file-input");
      const beforeDisabledCount = readers.length;
      liveFileInput2.files = [{ size: 120, name: "dis.json" } as unknown as File];
      liveFileInput2.dispatchEvent(
        makeMiniEvent("change", { bubbles: true, target: liveFileInput2 }),
      );
      await flushReact();
      const disReader = readers[readers.length - 1];
      expect(readers.length).toBe(beforeDisabledCount + 1);
      await harness.rerender({
        projectId: "p2",
        clipId: "c2",
        defaultOpen: true,
        disabled: true,
        store,
      });
      expect(disReader.aborted).toBe(true);

      // Re-enable and start a read, then unmount must abort
      await harness.rerender({
        projectId: "p2",
        clipId: "c2",
        defaultOpen: true,
        disabled: false,
        store,
      });
      const liveFileInput3 = mustFind(harness.container, "roto-import-file-input");
      liveFileInput3.files = [{ size: 120, name: "um.json" } as unknown as File];
      liveFileInput3.dispatchEvent(
        makeMiniEvent("change", { bubbles: true, target: liveFileInput3 }),
      );
      await flushReact();
      unmountReader = readers[readers.length - 1];
    } finally {
      unregisterParent();
      await harness.unmount();
      Object.defineProperty(globalThis, "FileReader", { value: prevFR, configurable: true });
    }
    expect(unmountReader?.aborted).toBe(true);
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 6: RotoMatteStudioPanel 静的テーマ規約（ハードコード色・10px 未満・disabled 減衰・truncate・ux-v24 契約禁止）", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/features/keying/RotoMatteStudioPanel.tsx"),
      "utf-8",
    );
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toContain("rgba(");
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).not.toMatch(/\b(?:bg|border|text)-(?:white|black)\b/);
    expect(src).not.toContain("truncate");
    expect(src).not.toMatch(/\bmaxLength=/);
    // ux-v24-polish-645 rules:
    expect(src).not.toMatch(/text-\[var\(--status-danger\)\]/);
    expect(src).not.toMatch(/hover:text-\[var\(--status-danger\)\]/);
    expect(src).not.toMatch(
      /text-\[var\(--accent-on-solid\)\][^"\n]*hover:bg-\[var\(--tone-blue-bg-hover\)\]/,
    );
    expect(src).not.toMatch(/\bborder-0\b[^`]*DISABLED_CONTROL_CLS/);
  });
});
