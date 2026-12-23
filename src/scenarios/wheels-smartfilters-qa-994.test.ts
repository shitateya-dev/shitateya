import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  isStudioBlockingModalOpen,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  computeNextSmartFilterSeed,
  normalizeSmartFilterHexColor,
  parseSmartFilterSeed,
  readSmartFilterTextFileSafely,
  SMART_FILTER_SEED_MAX,
  SMART_FILTER_SEED_MIN,
  SmartFiltersPanel,
} from "../features/inspector/SmartFiltersPanel";
import {
  clearSmartFilterClipboard,
  SMART_FILTER_RECIPES_STORAGE_KEY,
} from "../features/inspector/smartFilterRecipeStore";
import {
  addSmartFilter,
  createEmptySmartFilterStack,
  type SmartFilterStack,
} from "../features/photo/smartFilterMath";
import {
  ColorWheelsPanel,
  formatSigned,
  handleColorWheelsKeyDown,
} from "../features/timeline/ColorWheelsPanel";
import { colorCurvesActions, DEFAULT_COLOR_CURVES } from "../features/timeline/colorCurvesStore";
import { colorNodeGraphActions } from "../features/timeline/colorNodeGraphStore";
import { powerGradesStoreActions } from "../features/timeline/powerGradesEngine";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

const REPO_ROOT = process.cwd();
const WHEELS_SRC_PATH = resolve(REPO_ROOT, "src/features/timeline/ColorWheelsPanel.tsx");
const FILTERS_SRC_PATH = resolve(REPO_ROOT, "src/features/inspector/SmartFiltersPanel.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot/act DOM harness (zero external deps, no dist/assets)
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
  dispatchEvent(ev: {
    type: string;
    key?: string;
    code?: string;
    shiftKey?: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    repeat?: boolean;
    isComposing?: boolean;
    keyCode?: number;
    target?: unknown;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }) {
    const captures = (this.listeners.get(ev.type) ?? []).filter((e) => e.capture).map((e) => e.fn);
    const bubbles = (this.listeners.get(ev.type) ?? []).filter((e) => !e.capture).map((e) => e.fn);
    for (const fn of [...captures, ...bubbles]) {
      fn(ev);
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
  isContentEditable = false;
  rectOverride = { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 };
  setPointerCapture = vi.fn();
  releasePointerCapture = vi.fn();
  hasPointerCapture = vi.fn(() => true);
  clickSpy: (() => void) | null = null;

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
  getBoundingClientRect() {
    return this.rectOverride;
  }
  closest() {
    return null;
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
    if (this.clickSpy) {
      this.clickSpy();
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
  dispatchEvent(ev: Record<string, unknown>) {
    const type = String(ev.type ?? "");
    const captures = (this.listeners.get(type) ?? []).filter((e) => e.capture).map((e) => e.fn);
    const bubbles = (this.listeners.get(type) ?? []).filter((e) => !e.capture).map((e) => e.fn);
    for (const fn of [...captures, ...bubbles]) {
      fn(ev);
    }
  }
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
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
    isPrimary: true,
    pointerId: 1,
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

function mustQuery(container: TestElement, selector: string): TestElement {
  const el = container.querySelector(selector);
  if (!el) throw new Error(`Expected element matching ${selector}`);
  return el;
}

function makeMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

let activeRoots: Root[] = [];

function installDomHarness() {
  const doc = new TestDocument();
  const FakeIFrame = class extends TestElement {};
  const win = Object.assign(new TestWindow(), {
    document: doc,
    HTMLElement: TestElement,
    HTMLIFrameElement: FakeIFrame,
    SVGElement: TestElement,
    Element: TestElement,
    Node: TestNode,
    Text: TestText,
  });
  doc.defaultView = win as unknown as Record<string, unknown>;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("HTMLIFrameElement", FakeIFrame);
  vi.stubGlobal("SVGElement", TestElement);
  vi.stubGlobal("ShadowRoot", class FakeShadowRoot extends TestNode {});
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("Text", TestText);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root: Root = createRoot(container as unknown as Element);
  activeRoots.push(root);
  return { doc, win, container, root };
}

function makeClip(id: string, name: string, exposure = 0): TimelineClipDto_Serialize {
  return {
    id,
    name,
    assetId: `asset_${id}`,
    startMs: 0,
    durationMs: 5000,
    sourceInMs: 0,
    sourceOutMs: 5000,
    speed: 1,
    volume: 1,
    muted: false,
    opacity: 1,
    fadeInMs: 0,
    fadeOutMs: 0,
    blendMode: "normal",
    transitionIn: null,
    transitionOut: null,
    transform: {
      scaleX: 1,
      scaleY: 1,
      positionX: 0,
      positionY: 0,
      rotationDeg: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      flipH: false,
      flipV: false,
    },
    adjustment: {
      exposure,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    },
    effects: [],
    keyframes: [],
  } as unknown as TimelineClipDto_Serialize;
}

function makeStudio(
  projectId: string,
  clips: TimelineClipDto_Serialize[],
  overrides: Record<string, unknown> = {},
): StudioStateController {
  return {
    project: {
      id: projectId,
      name: `Project ${projectId}`,
      canvas: { width: 1920, height: 1080 },
    },
    timeline: {
      id: "tl_994",
      name: "Main",
      fpsNum: 30,
      fpsDen: 1,
      totalDurationMs: 15000,
      audioMixPreset: "standard",
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          muted: false,
          solo: false,
          hidden: false,
          locked: false,
          clips,
          subtitleCues: [],
          defaultSubtitleStyle: null,
        },
      ],
      markers: [],
      beatMarkersMs: [],
    },
    workspace: "timeline",
    activeStudioMode: "timeline",
    density: "laptop",
    exportModalOpen: false,
    selectedTrackId: "v1",
    selectedClipId: clips[0]?.id ?? null,
    updateSelectedClipAdjustment: vi.fn(async () => undefined),
    batchUpdateClipAdjustments: vi.fn(async () => undefined),
    syncClipAdvancedColor: vi.fn(async () => undefined),
    upsertCustomLut: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as StudioStateController;
}

describe("Issue #994: ColorWheelsPanel & SmartFiltersPanel 全面 UX・安全性・視認性シナリオ", () => {
  beforeEach(() => {
    clearSmartFilterClipboard();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  afterEach(async () => {
    for (const root of activeRoots) {
      try {
        await act(async () => {
          root.unmount();
        });
      } catch {
        // Ignore already-unmounted test roots
      }
    }
    activeRoots = [];
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("シナリオ 1-1: formatSigned 符号なしゼロ・カラーホイール実DOM ドラッグ境界・dblclick伝播防止・クリップ切替誤上書き防止", async () => {
    expect(formatSigned(Number.NaN, 2)).toBe("0.00");
    expect(formatSigned(Number.POSITIVE_INFINITY, 2)).toBe("0.00");
    expect(formatSigned(-0, 2)).toBe("0.00");
    expect(formatSigned(0.0001, 2)).toBe("0.00");
    expect(formatSigned(-0.0001, 2)).toBe("0.00");
    expect(formatSigned(0.25, 2)).toBe("+0.25");
    expect(formatSigned(-0.25, 2)).toBe("-0.25");

    const { container, win, root } = installDomHarness();
    const clipA = makeClip("clip_a", "Clip A", 0);
    const clipB = makeClip("clip_b", "Clip B", 0.2);
    const updateSpy = vi.fn(async (_next: Record<string, unknown>) => undefined);
    const studioA = makeStudio("proj_994", [clipA, clipB], {
      updateSelectedClipAdjustment: updateSpy,
    });

    await act(async () => {
      root.render(createElement(ColorWheelsPanel, { studio: studioA, selectedClip: clipA }));
    });

    const liftWheel = mustQuery(container, '[aria-label="暗部 (Lift) カラーホイール"]');
    const liftRange = mustQuery(container, '[aria-label="暗部 (Lift) 輝度ホイール"]');

    // rect.width === 0 / 非有限座標は 0 除算・NaN・Escape 登録残留を起こさず無視される (pointerup 無しで検証)
    liftWheel.rectOverride = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    await act(async () => {
      fireReactProp(liftWheel, "onPointerDown", { clientX: 50, clientY: 50, pointerId: 1 });
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);

    liftWheel.rectOverride = { left: 0, top: 0, width: 80, height: 80, right: 80, bottom: 80 };
    await act(async () => {
      fireReactProp(liftWheel, "onPointerDown", { clientX: Number.NaN, clientY: 40, pointerId: 1 });
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);

    // 副ポインター (isPrimary: false)・右クリック (button: 2) は無視される
    await act(async () => {
      fireReactProp(liftWheel, "onPointerDown", {
        clientX: 70,
        clientY: 20,
        button: 2,
        isPrimary: true,
        pointerId: 2,
      });
      fireReactProp(liftWheel, "onPointerDown", {
        clientX: 70,
        clientY: 20,
        button: 0,
        isPrimary: false,
        pointerId: 3,
      });
    });
    expect(updateSpy).not.toHaveBeenCalled();

    // 通常ドラッグ中にクリップ A -> B へ切替: ドラッグ中断 & A の値で B を上書きしない
    await act(async () => {
      fireReactProp(liftWheel, "onPointerDown", { clientX: 70, clientY: 40, pointerId: 7 });
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(hasActiveModalEscapeHandler()).toBe(true);

    updateSpy.mockClear();
    await act(async () => {
      root.render(createElement(ColorWheelsPanel, { studio: studioA, selectedClip: clipB }));
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    // 遅延 pointermove / pointercancel / window Escape が来ても B を上書きしない
    await act(async () => {
      fireReactProp(liftWheel, "onPointerMove", { clientX: 10, clientY: 10, pointerId: 7 });
      fireReactProp(liftWheel, "onPointerCancel", { pointerId: 7 });
    });
    expect(updateSpy).not.toHaveBeenCalled();

    // 通常ドラッグ中の非変換 Escape は開始ベクトルへ復元、IME 変換中 Escape は素通り
    updateSpy.mockClear();
    await act(async () => {
      fireReactProp(liftWheel, "onPointerDown", { clientX: 74, clientY: 40, pointerId: 9 });
    });
    expect(hasActiveModalEscapeHandler()).toBe(true);
    const imeEsc = {
      type: "keydown",
      key: "Escape",
      isComposing: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    await act(async () => {
      win.dispatchEvent(imeEsc);
    });
    expect(imeEsc.preventDefault).not.toHaveBeenCalled();
    expect(hasActiveModalEscapeHandler()).toBe(true);

    const realEsc = {
      type: "keydown",
      key: "Escape",
      isComposing: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    await act(async () => {
      win.dispatchEvent(realEsc);
    });
    expect(realEsc.preventDefault).toHaveBeenCalledTimes(1);
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);
    // 開始ベクトル (clipB: temperature=0, shadows=0, exposure=0.2) へ復元されていること
    expect(updateSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(updateSpy.mock.calls.at(-1)?.[0]).toMatchObject({
      temperature: 0,
      shadows: 0,
    });

    // 輝度スライダーの doubleClick は e.stopPropagation() され、色味 (x/y) をリセットせず luma のみ 0 にする
    let liveClipB: TimelineClipDto_Serialize = { ...clipB };
    const syncSpy = vi.fn(async (next: Record<string, unknown>) => {
      liveClipB = {
        ...liveClipB,
        adjustment: next as unknown as TimelineClipDto_Serialize["adjustment"],
      };
    });
    const studioLive = makeStudio("proj_994", [clipA, liveClipB], {
      updateSelectedClipAdjustment: syncSpy,
    });
    await act(async () => {
      root.render(createElement(ColorWheelsPanel, { studio: studioLive, selectedClip: liveClipB }));
    });
    await act(async () => {
      fireReactProp(liftWheel, "onPointerDown", { clientX: 70, clientY: 40, pointerId: 10 });
      fireReactProp(liftWheel, "onPointerUp", { pointerId: 10 });
    });
    const afterDrag = syncSpy.mock.calls.at(-1)?.[0] as
      | { temperature?: number; shadows?: number }
      | undefined;
    expect(Math.abs(afterDrag?.temperature ?? 0)).toBeGreaterThan(0.05);

    // 親が更新済み adjustment を渡して再描画しても色味が保持される
    await act(async () => {
      root.render(
        createElement(ColorWheelsPanel, {
          studio: makeStudio("proj_994", [clipA, liveClipB], {
            updateSelectedClipAdjustment: syncSpy,
          }),
          selectedClip: liveClipB,
        }),
      );
    });

    syncSpy.mockClear();
    await act(async () => {
      liftRange.value = "0.6";
      fireReactProp(liftRange, "onChange", { target: liftRange, currentTarget: liftRange });
    });
    const afterLuma = syncSpy.mock.calls.at(-1)?.[0] as
      | { temperature?: number; shadows?: number }
      | undefined;
    expect(afterLuma?.shadows).toBeCloseTo(0.6, 2);
    expect(Math.abs(afterLuma?.temperature ?? 0)).toBeGreaterThan(0.05);
    expect(afterLuma?.temperature).toBeCloseTo(afterDrag?.temperature ?? 0, 2);

    await act(async () => {
      root.render(
        createElement(ColorWheelsPanel, {
          studio: makeStudio("proj_994", [clipA, liveClipB], {
            updateSelectedClipAdjustment: syncSpy,
          }),
          selectedClip: liveClipB,
        }),
      );
    });

    let dblStopped = false;
    await act(async () => {
      dblStopped = fireReactProp(liftRange, "onDoubleClick").stopped;
    });
    expect(dblStopped).toBe(true);
    const afterResetLuma = syncSpy.mock.calls.at(-1)?.[0] as
      | { temperature?: number; shadows?: number }
      | undefined;
    expect(afterResetLuma?.shadows).toBe(0);
    expect(Math.abs(afterResetLuma?.temperature ?? 0)).toBeGreaterThan(0.05);
    expect(afterResetLuma?.temperature).toBeCloseTo(afterDrag?.temperature ?? 0, 2);

    // 非有限 range 値は無視
    syncSpy.mockClear();
    await act(async () => {
      liftRange.value = "NaN";
      fireReactProp(liftRange, "onChange", { target: liftRange, currentTarget: liftRange });
    });
    expect(syncSpy).not.toHaveBeenCalled();

    // アンマウント時は Escape 残留なし
    await act(async () => {
      root.unmount();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 1-2: Shift+D の repeat・IME・他モーダル遮断と 4 キー互換", () => {
    const onToggleAllBypass = vi.fn();
    const baseCtx = {
      mode: "timeline",
      exportModalOpen: false,
      hasSelectedClip: true,
      onToggleAllBypass,
    };
    const mkEv = (extra: Record<string, unknown> = {}) => ({
      key: "D",
      code: "KeyD",
      metaKey: false,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
      repeat: false,
      isComposing: false,
      target: null,
      preventDefault: vi.fn(),
      ...extra,
    });

    // repeat / IME / exportModalOpen / modalOpen すべて抑止
    expect(handleColorWheelsKeyDown(mkEv({ repeat: true }), baseCtx)).toBe(false);
    expect(handleColorWheelsKeyDown(mkEv({ isComposing: true }), baseCtx)).toBe(false);
    expect(handleColorWheelsKeyDown(mkEv({ keyCode: 229 }), baseCtx)).toBe(false);
    expect(handleColorWheelsKeyDown(mkEv(), { ...baseCtx, exportModalOpen: true })).toBe(false);
    expect(handleColorWheelsKeyDown(mkEv(), { ...baseCtx, modalOpen: true })).toBe(false);
    expect(onToggleAllBypass).not.toHaveBeenCalled();

    // 既存 4 キー ctx 互換で通常 Shift+D は成功
    const okEv = mkEv();
    expect(handleColorWheelsKeyDown(okEv, baseCtx)).toBe(true);
    expect(okEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(onToggleAllBypass).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 1-3: 非同期失敗・null戻り値の role='alert'・成功通知消去・多重一括適用排他・カーブのみ全戻し有効・作品切替清掃", async () => {
    const { container, root } = installDomHarness();
    const clipA = makeClip("c1", "Cut 1", 0);
    const clipB = makeClip("c2", "Cut 2", 0);
    const rejectUpdate = vi.fn(async () => {
      throw new Error("save failed");
    });
    const studioFail = makeStudio("proj_fail", [clipA, clipB], {
      updateSelectedClipAdjustment: rejectUpdate,
    });

    await act(async () => {
      root.render(createElement(ColorWheelsPanel, { studio: studioFail, selectedClip: clipA }));
    });

    // クリップ B への切替後、残った act なしの更新を出さない
    await act(async () => {
      mustQuery(container, '[data-testid="color-grade-all-bypass-btn"]').click();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="color-wheels-status"]')?.getAttribute("role"),
    ).toBe("status");

    const liftRange = mustQuery(container, '[aria-label="暗部 (Lift) 輝度ホイール"]');
    await act(async () => {
      liftRange.value = "0.5";
      fireReactProp(liftRange, "onChange", { target: liftRange, currentTarget: liftRange });
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="color-wheels-error"]')?.getAttribute("role"),
    ).toBe("alert");
    expect(container.querySelector('[data-testid="color-wheels-status"]')).toBeNull();
    // 失敗後は楽観更新した wheelsByClip が直前値 (0) へロールバックされる
    expect(Number(liftRange.value)).toBeCloseTo(0, 2);

    // null 戻り値も alert で検知 + ロールバック
    const nullUpdate = vi.fn(async () => null);
    await act(async () => {
      root.render(
        createElement(ColorWheelsPanel, {
          studio: makeStudio("proj_null", [clipA], { updateSelectedClipAdjustment: nullUpdate }),
          selectedClip: clipA,
        }),
      );
    });
    // 作品切替で前作品のエラーが清掃される
    expect(container.querySelector('[data-testid="color-wheels-error"]')).toBeNull();
    await act(async () => {
      liftRange.value = "-0.4";
      fireReactProp(liftRange, "onChange", { target: liftRange, currentTarget: liftRange });
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="color-wheels-error"]')?.getAttribute("role"),
    ).toBe("alert");
    expect(Number(liftRange.value)).toBeCloseTo(0, 2);

    // カラーカーブのみ変更されている状態でも上部「全戻し」が有効
    const curveClip = makeClip("c_curve", "Curve Clip", 0);
    await act(async () => {
      colorNodeGraphActions.resetClipGraph("proj_curve", "c_curve");
      colorCurvesActions.setClipColorCurves("proj_curve", "c_curve", {
        ...DEFAULT_COLOR_CURVES,
        enabled: true,
        hue_vs_hue: [{ x: 0.4, y: 0.25 }],
      });
      root.render(
        createElement(ColorWheelsPanel, {
          studio: makeStudio("proj_curve", [curveClip]),
          selectedClip: curveClip,
        }),
      );
    });
    const resetAllBtn = container
      .querySelectorAll("button")
      .find((b) => b.textContent.includes("全戻し"));
    expect(resetAllBtn?.disabled).toBe(false);

    // トラック一括適用: 同ティック二重クリックは 1 回だけ実行される
    let resolveBatch!: () => void;
    const batchSpy = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveBatch = resolve;
        }),
    );
    const clipX = makeClip("cx1", "Cut X1", 0.5);
    const clipY = makeClip("cx2", "Cut X2", 0);
    await act(async () => {
      root.render(
        createElement(ColorWheelsPanel, {
          studio: makeStudio("proj_batch", [clipX, clipY], {
            batchUpdateClipAdjustments: batchSpy,
          }),
          selectedClip: clipX,
          initialPowerGradesOpen: true,
        }),
      );
    });
    const pgToggle = container.querySelector('[data-testid="timeline-powergrades-toggle"]');
    if (pgToggle && pgToggle.getAttribute("aria-expanded") !== "true") {
      await act(async () => {
        pgToggle.click();
      });
    }
    const trackBtn = mustQuery(container, '[data-testid="powergrades-batch-track-btn"]');
    await act(async () => {
      trackBtn.click();
      trackBtn.click();
    });
    expect(batchSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveBatch();
      await Promise.resolve();
    });

    // クリーンアップ: 先に保存していたカーブをアンマウント後に初期化（act 警告ゼロ）
    await act(async () => {
      root.unmount();
    });
    colorCurvesActions.resetClipColorCurves("proj_curve", "c_curve");
    powerGradesStoreActions.resetPowerGradesState();
  });

  it("シナリオ 2-1: 粒子シード範囲 1..99991・正規化・厳密拒否・カラー正規化・安全読込全分岐", async () => {
    expect(parseSmartFilterSeed("１３３７")).toBe(1337);
    expect(parseSmartFilterSeed("　＋０００４２　")).toBe(42);
    expect(parseSmartFilterSeed(String(SMART_FILTER_SEED_MIN))).toBe(1);
    expect(parseSmartFilterSeed(String(SMART_FILTER_SEED_MAX))).toBe(99991);

    for (const bad of [
      "",
      "   ",
      "0",
      "99992",
      "-1",
      "－５",
      "12.0",
      "12.5",
      "123abc",
      "1e3",
      "0x10",
      "NaN",
      "Infinity",
    ]) {
      expect(parseSmartFilterSeed(bad), `Seed should reject ${JSON.stringify(bad)}`).toBeNull();
    }

    expect(computeNextSmartFilterSeed(Number.NaN)).toBeGreaterThanOrEqual(SMART_FILTER_SEED_MIN);
    expect(computeNextSmartFilterSeed(-50)).toBeLessThanOrEqual(SMART_FILTER_SEED_MAX);

    // カラー正規化 (#rgb / 大文字 / 空白 / アルファ付き / 不正値)
    expect(normalizeSmartFilterHexColor("#fff", "#14213d")).toBe("#ffffff");
    expect(normalizeSmartFilterHexColor(" #F0a ", "#14213d")).toBe("#ff00aa");
    expect(normalizeSmartFilterHexColor("#AABBCC", "#14213d")).toBe("#aabbcc");
    expect(normalizeSmartFilterHexColor("#ff00ff88", "#14213d")).toBe("#14213d");
    expect(normalizeSmartFilterHexColor("invalid", "#ffd166")).toBe("#ffd166");

    // readSmartFilterTextFileSafely: reject / sync throw / FileReader 全分岐
    expect((await readSmartFilterTextFileSafely({ text: async () => "ok" })).ok).toBe(true);
    expect(
      (
        await readSmartFilterTextFileSafely({
          text: async () => {
            throw new Error("read fail");
          },
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await readSmartFilterTextFileSafely({
          text: () => {
            throw new Error("sync throw");
          },
        })
      ).ok,
    ).toBe(false);

    class FakeFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      static mode: "load" | "error" | "abort" | "throw" = "load";
      readAsText() {
        if (FakeFileReader.mode === "throw") throw new Error("boom");
        queueMicrotask(() => {
          if (FakeFileReader.mode === "load") {
            this.result = "fr-ok";
            this.onload?.();
          } else if (FakeFileReader.mode === "error") {
            this.onerror?.();
          } else {
            this.onabort?.();
          }
        });
      }
    }
    vi.stubGlobal("FileReader", FakeFileReader);
    const blobLike = { text: undefined };
    FakeFileReader.mode = "load";
    expect(await readSmartFilterTextFileSafely(blobLike)).toEqual({ ok: true, text: "fr-ok" });
    FakeFileReader.mode = "error";
    expect((await readSmartFilterTextFileSafely(blobLike)).ok).toBe(false);
    FakeFileReader.mode = "abort";
    expect((await readSmartFilterTextFileSafely(blobLike)).ok).toBe(false);
    FakeFileReader.mode = "throw";
    expect((await readSmartFilterTextFileSafely(blobLike)).ok).toBe(false);
  });

  it("シナリオ 2-2: SmartFiltersPanel 実DOM — シード確定/取消/IME/LIFO Escape階層・レシピ保護・disabled完全遮断・非同期排他/alert分離", async () => {
    const { container, root } = installDomHarness();
    const storage = makeMemoryStorage();
    let stack: SmartFilterStack = addSmartFilter(
      createEmptySmartFilterStack(),
      "film_grain",
      "fg1",
    );
    stack = addSmartFilter(stack, "gradient_map", "gm1");
    // 欠損/不正色を含む gradient_map でも落ちない
    const brokenStopsStack: SmartFilterStack = {
      bypass: false,
      filters: stack.filters.map((f) =>
        f.kind === "gradient_map"
          ? {
              ...f,
              params: {
                ...f.params,
                stops: [{ position: 0, colorHex: "#f0a" }],
              },
            }
          : f,
      ),
    };
    const onChange = vi.fn((next: SmartFilterStack) => {
      stack = next;
    });

    await act(async () => {
      root.render(
        createElement(SmartFiltersPanel, {
          stack: brokenStopsStack,
          onChange,
          layerName: "Layer A",
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          storage,
        }),
      );
    });

    // 1色 & #f0a でも正規化されてクラッシュしない
    const colorInput = mustQuery(container, '[aria-label="暗部 カラー"]');
    expect(colorInput.value).toBe("#ff00aa");

    // 粒子シード: 不正値 "123abc" は復元・Enter→Blur二重確定なし・Esc→Blur非保存・全角 "１３３７" -> "２０４８" 確定
    const seedInput = mustQuery(container, '[data-testid="smart-filters-seed-input"]');
    expect(seedInput.value).toBe("1337");

    await act(async () => {
      seedInput.focus();
    });
    await act(async () => {
      setInputValue(seedInput, "123abc");
    });
    await act(async () => {
      fireReactProp(seedInput, "onKeyDown", { key: "Enter" });
    });
    expect(seedInput.value).toBe("1337");
    expect(onChange).not.toHaveBeenCalled();

    // IME 変換中・repeat Enter は無視
    await act(async () => {
      seedInput.focus();
    });
    await act(async () => {
      setInputValue(seedInput, "2048");
    });
    await act(async () => {
      fireReactProp(seedInput, "onKeyDown", { key: "Enter", isComposing: true });
      fireReactProp(seedInput, "onKeyDown", { key: "Enter", keyCode: 229 });
      fireReactProp(seedInput, "onKeyDown", { key: "Enter", repeat: true });
    });
    expect(onChange).not.toHaveBeenCalled();

    // Escape 取消直後の blur でも保存されない
    await act(async () => {
      fireReactProp(seedInput, "onKeyDown", { key: "Escape" });
      seedInput.blur();
    });
    expect(seedInput.value).toBe("1337");
    expect(onChange).not.toHaveBeenCalled();

    // 通常全角確定 (1 回のみ)
    await act(async () => {
      seedInput.focus();
    });
    await act(async () => {
      setInputValue(seedInput, "２０４８");
    });
    await act(async () => {
      fireReactProp(seedInput, "onKeyDown", { key: "Enter" });
      seedInput.blur();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(
      (
        onChange.mock.calls[0][0].filters[0] as Extract<
          SmartFilterStack["filters"][number],
          { kind: "film_grain" }
        >
      ).params.seed,
    ).toBe(2048);

    // LIFO 階層: addMenuOpen + recipeName focus -> Escape 1回目で入力欄取消、2回目でメニュー閉鎖
    const addBtn = mustQuery(container, '[data-testid="smart-filters-add-button"]');
    const recipeInput = mustQuery(container, '[data-testid="smart-filters-recipe-name-input"]');
    await act(async () => {
      addBtn.click();
    });
    expect(container.querySelector('[data-testid="smart-filters-add-menu"]')).toBeTruthy();
    await act(async () => {
      recipeInput.focus();
      setInputValue(recipeInput, "下書きレシピ");
    });
    // 無関係な再描画が来ても下書きが残る
    await act(async () => {
      root.render(
        createElement(SmartFiltersPanel, {
          stack: brokenStopsStack,
          onChange,
          layerName: "Layer A",
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          storage,
        }),
      );
    });
    expect(recipeInput.value).toBe("下書きレシピ");

    // IME 変換中・repeat Enter では保存されない
    await act(async () => {
      fireReactProp(recipeInput, "onKeyDown", { key: "Enter", isComposing: true });
      fireReactProp(recipeInput, "onKeyDown", { key: "Enter", repeat: true });
    });
    expect(storage.getItem(SMART_FILTER_RECIPES_STORAGE_KEY)).toBeNull();

    // 1回目 Escape: recipeInput のみ取消・メニューはまだ開いている
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(recipeInput.value).toBe("");
    expect(container.querySelector('[data-testid="smart-filters-add-menu"]')).toBeTruthy();

    // 2回目 Escape: addMenu が閉じて Escape スタック空
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(container.querySelector('[data-testid="smart-filters-add-menu"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);

    // レシピ保存: 空名で role="alert"、正常名で role="status"
    await act(async () => {
      mustQuery(container, '[data-testid="smart-filters-recipe-save"]').click();
    });
    expect(
      container.querySelector('[data-testid="smart-filters-feedback"]')?.getAttribute("role"),
    ).toBe("alert");
    await act(async () => {
      setInputValue(recipeInput, "シネマ質感");
    });
    await act(async () => {
      mustQuery(container, '[data-testid="smart-filters-recipe-save"]').click();
    });
    expect(
      container.querySelector('[data-testid="smart-filters-feedback"]')?.getAttribute("role"),
    ).toBe("status");

    // JSON 書出: clipboard.writeText 失敗時は成功偽装せず role="alert"
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error("denied");
        }),
      },
    });
    await act(async () => {
      mustQuery(container, '[data-testid="smart-filters-json-export"]').click();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="smart-filters-feedback"]')?.getAttribute("role"),
    ).toBe("alert");

    // ファイル保存: URL.createObjectURL 未定義時は role="alert"（成功表示なし）
    const origUrl = globalThis.URL;
    vi.stubGlobal("URL", { ...origUrl, createObjectURL: undefined });
    await act(async () => {
      mustQuery(container, '[data-testid="smart-filters-json-download"]').click();
    });
    expect(
      container.querySelector('[data-testid="smart-filters-feedback"]')?.getAttribute("role"),
    ).toBe("alert");

    // ファイル読込排他 + currentTarget.value 同期リセット + layerName 切替で stale 応答破棄
    let resolveSlowFile!: (t: string) => void;
    const fileInput = mustQuery(container, 'input[aria-label="レシピ JSON ファイルを選択"]');
    const dupText = vi.fn(async () => '{"recipes":[]}');
    await act(async () => {
      fileInput.files = [
        {
          text: () =>
            new Promise<string>((r) => {
              resolveSlowFile = r;
            }),
        },
      ];
      fileInput.value = "slow.json";
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
      expect(fileInput.value).toBe("");
      // 二重選択: 2 本目は text() 自体呼ばれない
      fileInput.files = [{ text: dupText }];
      fileInput.value = "dup.json";
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
      expect(fileInput.value).toBe("");
    });
    expect(dupText).not.toHaveBeenCalled();

    // レイヤー B へ切替 -> 古いフィードバック清掃 & stale 応答破棄
    await act(async () => {
      root.render(
        createElement(SmartFiltersPanel, {
          stack: brokenStopsStack,
          onChange,
          layerName: "Layer B",
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          storage,
        }),
      );
    });
    expect(container.querySelector('[data-testid="smart-filters-feedback"]')).toBeNull();
    await act(async () => {
      resolveSlowFile(
        '{"recipes":[{"name":"STALE","filters":[{"kind":"denoise","enabled":true,"params":{}}]}]}',
      );
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="smart-filters-feedback"]')).toBeNull();

    // disabled={true} 化: addMenu 自動閉鎖、隠し file input には disabled を付けない（既存契約）
    await act(async () => {
      addBtn.click();
    });
    expect(container.querySelector('[data-testid="smart-filters-add-menu"]')).toBeTruthy();
    await act(async () => {
      root.render(
        createElement(SmartFiltersPanel, {
          stack: brokenStopsStack,
          onChange,
          layerName: "Layer B",
          disabled: true,
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          storage,
        }),
      );
    });
    expect(container.querySelector('[data-testid="smart-filters-add-menu"]')).toBeNull();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    expect(mustQuery(container, 'input[aria-label="レシピ JSON ファイルを選択"]').disabled).toBe(
      false,
    );
    expect(mustQuery(container, '[data-testid="smart-filters-json-file-btn"]').disabled).toBe(true);
    // disabled 中のファイル発火も早期リターン
    const disabledText = vi.fn(async () => '{"recipes":[]}');
    await act(async () => {
      fileInput.files = [{ text: disabledText }];
      fileInput.value = "blocked.json";
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
    });
    expect(fileInput.value).toBe("");
    expect(disabledText).not.toHaveBeenCalled();

    // アンマウント後 Escape 誤点灯ゼロ
    await act(async () => {
      root.unmount();
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 3-1: 両パネルのテーマ視認性・極小文字・固定色・減光無効・currentTarget・dist/assets非依存の規約", () => {
    for (const [label, filePath] of [
      ["ColorWheelsPanel.tsx", WHEELS_SRC_PATH],
      ["SmartFiltersPanel.tsx", FILTERS_SRC_PATH],
    ] as const) {
      const src = readFileSync(filePath, "utf8");
      expect(src, `${label} rgba(`).not.toMatch(/rgba\(/);
      expect(src, `${label} hover:brightness-110`).not.toContain("hover:brightness-110");
      expect(src, `${label} hover:text-[var(--status-danger)]`).not.toContain(
        "hover:text-[var(--status-danger)]",
      );
      expect(src, `${label} text-[<10px/10.5px]`).not.toMatch(/text-\[(?:[0-9]|10\.5)px\]/);
      expect(src, `${label} disabled:opacity-<100`).not.toMatch(
        /disabled:opacity-(?:[0-9]|[1-9][0-9])\b/,
      );
      expect(src, `${label} var(--...)/alpha`).not.toMatch(/var\(--[a-z0-9-]+\)\]\/[0-9]{2,3}\b/);
      expect(src, `${label} opacity-25/50/95`).not.toMatch(/\bopacity-(?:25|50|95)\b/);
      expect(src, `${label} event.target.value = ""`).not.toMatch(/event\.target\.value\s*=\s*""/);
      expect(src, `${label} must not rely on dist/assets`).not.toContain("dist/assets");
    }

    // LIFO sanity
    const seen: string[] = [];
    const u1 = registerModalEscapeHandler(() => seen.push("outer"));
    const u2 = registerModalEscapeHandler(() => seen.push("inner"));
    expect(invokeTopModalEscapeHandler()).toBe(true);
    expect(seen).toEqual(["inner"]);
    u2();
    u1();
    expect(isStudioBlockingModalOpen({ exportModalOpen: false })).toBe(false);
  });
});
