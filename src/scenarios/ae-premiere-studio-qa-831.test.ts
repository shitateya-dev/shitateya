import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { CompoundSequenceBar } from "../features/timeline/CompoundSequenceBar";
import {
  compoundSequenceStoreActions,
  getCompoundSequenceState,
} from "../features/timeline/compoundSequenceStore";
import { DepthCameraStudioModal } from "../features/timeline/DepthCameraStudioModal";
import { depthCameraStoreActions } from "../features/timeline/depthCameraStore";
import { PreviewCacheDiagnosticsPanel } from "../features/timeline/PreviewCacheDiagnosticsPanel";
import { buildLocalPreviewCachePlan } from "../features/timeline/previewCacheStore";
import { createSpeedRampPanelActions, SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import {
  applySpeedRampPreset,
  createDefaultSpeedRampConfig,
  type SpeedRampConfig,
} from "../features/timeline/speedRampCurve";
import { TrackMatteStudioModal } from "../features/timeline/TrackMatteStudioModal";
import { getTrackMatteState, trackMatteStoreActions } from "../features/timeline/trackMatteStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

const TARGET_FILES = [
  "src/features/timeline/DepthCameraStudioModal.tsx",
  "src/features/timeline/TrackMatteStudioModal.tsx",
  "src/features/timeline/SpeedRampPanel.tsx",
  "src/features/timeline/CompoundSequenceBar.tsx",
  "src/features/timeline/PreviewCacheDiagnosticsPanel.tsx",
] as const;

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot/act DOM harness (no external jsdom/happy-dom)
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
  getListeners(type: string, capture: boolean): Array<(ev: unknown) => void> {
    return (this.listeners.get(type) ?? []).filter((e) => e.capture === capture).map((e) => e.fn);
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
  isContentEditable = false;
  rect = { left: 0, top: 0, width: 320, height: 176, right: 320, bottom: 176 };
  captureThrows = false;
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
  getBoundingClientRect() {
    return this.rect;
  }
  setPointerCapture(pointerId: number) {
    if (this.captureThrows) throw new Error("pointer capture denied");
    this.capturedPointers.add(pointerId);
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }
  releasePointerCapture(pointerId: number) {
    this.capturedPointers.delete(pointerId);
  }
  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    dispatchEvent(this, "blur", {});
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  getContext() {
    return null;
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
      if (selector === "svg text") return el.tagName === "text";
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

function getReactProps(el: TestElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}

function dispatchEvent(
  target: TestElement,
  type: string,
  extra: Record<string, unknown> = {},
  options: { bubbles?: boolean; currentTarget?: TestElement } = {},
) {
  let defaultPrevented = false;
  let stopped = false;
  const bubbles = options.bubbles ?? true;
  const ev: Record<string, unknown> = {
    type,
    target,
    currentTarget: options.currentTarget ?? target,
    bubbles,
    cancelable: true,
    isComposing: false,
    keyCode: 0,
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    stopImmediatePropagation() {
      stopped = true;
    },
    nativeEvent: null as unknown,
    ...extra,
  };
  ev.nativeEvent = ev;

  const EVENT_PROP_MAP: Record<string, string> = {
    click: "onClick",
    change: "onChange",
    focus: "onFocus",
    blur: "onBlur",
    keydown: "onKeyDown",
    keyup: "onKeyUp",
    mousedown: "onMouseDown",
    mouseup: "onMouseUp",
    pointerdown: "onPointerDown",
    pointermove: "onPointerMove",
    pointerup: "onPointerUp",
    pointercancel: "onPointerCancel",
    lostpointercapture: "onLostPointerCapture",
  };
  const propName = EVENT_PROP_MAP[type] ?? `on${type.charAt(0).toUpperCase()}${type.slice(1)}`;
  const reactCaptureName = `${propName}Capture`;
  const pathNodes: TestElement[] = [];
  let cur: TestNode | null = target;
  while (cur) {
    if (cur instanceof TestElement) pathNodes.unshift(cur);
    cur = cur.parentNode;
  }
  // Capture phase
  for (const node of pathNodes) {
    if (stopped) break;
    ev.currentTarget = node;
    const cap = getReactProps(node)[reactCaptureName];
    if (typeof cap === "function") cap(ev);
    if (node !== target.ownerDocument?.body.firstChild) {
      for (const fn of node.getListeners(type, true)) fn(ev);
    }
  }
  // Bubble phase (skip React root container's delegated listener so handlers fire exactly once)
  const bubbleList = bubbles ? [...pathNodes].reverse() : [target];
  for (const node of bubbleList) {
    if (stopped) break;
    ev.currentTarget = node;
    const handler = getReactProps(node)[propName];
    if (typeof handler === "function") handler(ev);
    if (node !== target.ownerDocument?.body.firstChild) {
      for (const fn of node.getListeners(type, false)) fn(ev);
    }
  }
  return ev;
}

interface Harness {
  document: TestDocument;
  window: Record<string, unknown>;
  container: TestElement;
  dispatchWindow: (
    type: string,
    extra?: Record<string, unknown>,
    capture?: boolean,
  ) => Record<string, unknown>;
  windowListenerCount: (type: string) => number;
  cleanup: () => void;
}

function setupDom(): Harness {
  const doc = new TestDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const winListeners = new Map<string, ListenerEntry[]>();
  const win: Record<string, unknown> = {
    document: doc,
    HTMLElement: TestElement,
    HTMLIFrameElement: class TestIFrameElement extends TestElement {},
    Node: TestNode,
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
      const list = winListeners.get(type) ?? [];
      if (!list.some((item) => item.fn === fn && item.capture === capture)) {
        list.push({ fn, capture });
        winListeners.set(type, list);
      }
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opt?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof opt === "boolean" ? opt : Boolean(opt?.capture);
      const list = winListeners.get(type);
      if (!list) return;
      winListeners.set(
        type,
        list.filter((item) => !(item.fn === fn && item.capture === capture)),
      );
    },
    setInterval: (...args: Parameters<typeof globalThis.setInterval>) =>
      globalThis.setInterval(...args),
    clearInterval: (...args: Parameters<typeof globalThis.clearInterval>) =>
      globalThis.clearInterval(...args),
  };
  doc.defaultView = win;

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevHtml = (globalThis as Record<string, unknown>).HTMLElement;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    document: doc,
    window: win,
    container,
    dispatchWindow(type: string, extra: Record<string, unknown> = {}) {
      let stopped = false;
      let defaultPrevented = false;
      const ev: Record<string, unknown> = {
        type,
        isComposing: false,
        keyCode: 0,
        pointerId: 1,
        clientX: 0,
        clientY: 0,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          stopped = true;
        },
        nativeEvent: null as unknown,
        ...extra,
      };
      ev.nativeEvent = ev;
      const entries = [...(winListeners.get(type) ?? [])];
      for (const e of entries.filter((x) => x.capture)) {
        if (stopped) break;
        e.fn(ev);
      }
      for (const e of entries.filter((x) => !x.capture)) {
        if (stopped) break;
        e.fn(ev);
      }
      return ev;
    },
    windowListenerCount(type: string) {
      return (winListeners.get(type) ?? []).length;
    },
    cleanup() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtml;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
    },
  };
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected element/value: ${label}`);
  }
  return value;
}

function makeTimeline(
  totalDurationMs = 6000,
  projectId = "proj-831",
): TimelineSnapshotDto_Serialize {
  return {
    projectId,
    width: 1280,
    height: 720,
    fps: 30,
    totalDurationMs,
    tracks: [
      {
        id: "v1",
        name: "映像 1",
        kind: "video",
        muted: false,
        solo: false,
        locked: false,
        volume: 1,
        subtitleCues: [],
        clips: [
          {
            id: "clip_a",
            name: "背景・建物テストクリップ",
            sourcePath: "/tmp/a.mp4",
            startMs: 0,
            durationMs: totalDurationMs,
            trimStartMs: 0,
            opacity: 1,
            volume: 1,
            muted: false,
            fadeInMs: 0,
            fadeOutMs: 0,
            transform: {},
            adjustment: {},
            transitionIn: null,
            keyframes: [],
            effects: [],
          } as unknown as TimelineSnapshotDto_Serialize["tracks"][number]["clips"][number],
        ],
      },
      {
        id: "v2",
        name: "映像 2",
        kind: "video",
        muted: false,
        solo: false,
        locked: false,
        volume: 1,
        subtitleCues: [],
        clips: [
          {
            id: "clip_b",
            name: "前景・人物テストクリップ",
            sourcePath: "/tmp/b.mp4",
            startMs: 0,
            durationMs: totalDurationMs,
            trimStartMs: 0,
            opacity: 1,
            volume: 1,
            muted: false,
            fadeInMs: 0,
            fadeOutMs: 0,
            transform: {},
            adjustment: {},
            transitionIn: null,
            keyframes: [],
            effects: [],
          } as unknown as TimelineSnapshotDto_Serialize["tracks"][number]["clips"][number],
        ],
      },
    ],
    subtitleCues: [],
    markers: [],
  } as unknown as TimelineSnapshotDto_Serialize;
}

function makeStudio(overrides: Partial<StudioStateController> = {}): StudioStateController {
  const tl = overrides.timeline ?? makeTimeline();
  return {
    project: { id: tl.projectId ?? "proj-831", name: "QA 831" },
    timeline: tl,
    selectedClipId: "clip_a",
    playheadMs: 0,
    loadedImages: new Map(),
    setPlayheadMs: () => {},
    ...overrides,
  } as unknown as StudioStateController;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function compositeRgba(fg: string, bg: [number, number, number]): [number, number, number] {
  const m = fg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
  if (!m) return parseHex(fg);
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  const a = m[4] !== undefined ? Number(m[4]) : 1;
  return [
    Math.round(r * a + bg[0] * (1 - a)),
    Math.round(g * a + bg[1] * (1 - a)),
    Math.round(b * a + bg[2] * (1 - a)),
  ];
}

function luminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractCssBlockVars(css: string, selector: string): Record<string, string> {
  const idx = css.indexOf(selector);
  expect(idx).toBeGreaterThan(-1);
  const open = css.indexOf("{", idx);
  const close = css.indexOf("}", open);
  const body = css.slice(open + 1, close);
  const vars: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]] = m[2].trim();
  }
  return vars;
}

describe("AE & Premiere Studio QA (#831)", () => {
  let harness: Harness;
  let root: Root | null = null;

  beforeEach(() => {
    harness = setupDom();
    depthCameraStoreActions.reset();
    trackMatteStoreActions.reset();
    compoundSequenceStoreActions.initFromTimeline(makeTimeline());
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    for (let i = 0; i < 20 && hasActiveModalEscapeHandler(); i += 1) {
      invokeTopModalEscapeHandler();
    }
    harness.cleanup();
    vi.useRealTimers();
  });

  it("S1: DepthCameraStudioModal は二重背景ガード・LIFO Escape・再生タイマー単一維持・案件切替停止・SVG 10px 以上を守る", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const onClose = vi.fn();
    const playheadCalls: number[] = [];
    const setPlayheadMs = (ms: number) => playheadCalls.push(ms);
    let studio = makeStudio({ playheadMs: 0, setPlayheadMs });

    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(createElement(DepthCameraStudioModal, { studio, open: true, onClose }));
    });

    const modal = must(
      harness.container.querySelector('[data-testid="depth-camera-studio-modal"]'),
      "depth-camera-studio-modal",
    );
    const dialogBody = modal.childNodes[0] as TestElement;

    // 1. Secondary button, drag-out, pointercancel, window blur, mismatched pointerId do NOT close
    await act(async () => {
      dispatchEvent(modal, "pointerdown", { pointerId: 10, button: 2 });
      dispatchEvent(modal, "pointerup", { pointerId: 10, button: 2 });
      dispatchEvent(modal, "pointerdown", { pointerId: 11, button: 0 });
      dispatchEvent(dialogBody, "pointerup", { pointerId: 11, button: 0 });
      dispatchEvent(modal, "pointerdown", { pointerId: 12, button: 0 });
      dispatchEvent(modal, "pointercancel", { pointerId: 12 });
      dispatchEvent(modal, "pointerup", { pointerId: 12, button: 0 });
      dispatchEvent(modal, "pointerdown", { pointerId: 13, button: 0 });
      harness.dispatchWindow("blur");
      dispatchEvent(modal, "pointerup", { pointerId: 13, button: 0 });
      dispatchEvent(modal, "pointerdown", { pointerId: 14, button: 0 });
      dispatchEvent(modal, "pointerup", { pointerId: 99, button: 0 });
      // Also verify mouse fallback after pointercancel does NOT close
      dispatchEvent(modal, "mousedown", { button: 0 });
      dispatchEvent(modal, "pointerdown", { pointerId: 15, button: 0 });
      dispatchEvent(modal, "pointercancel", { pointerId: 15 });
      dispatchEvent(modal, "mouseup", { button: 0 });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    // 2. Playback advances across multiple ticks using ref (no stale 50ms loop) and stops on project switch
    const playBtn = must(
      harness.container.querySelector('[data-testid="depth-modal-play-btn"]'),
      "depth-modal-play-btn",
    );
    await act(async () => {
      dispatchEvent(playBtn, "click");
    });
    expect(playBtn.getAttribute("aria-label")).toBe("一時停止");
    await act(async () => {
      vi.advanceTimersByTime(260);
    });
    expect(playheadCalls.length).toBeGreaterThanOrEqual(4);
    expect(playheadCalls[playheadCalls.length - 1]).toBeGreaterThan(playheadCalls[0]);

    // Switch projectId -> playback stops
    const countBeforeSwitch = playheadCalls.length;
    studio = makeStudio({
      project: { id: "proj-other", name: "Other" } as StudioStateController["project"],
      timeline: makeTimeline(6000, "proj-other"),
      playheadMs: 0,
      setPlayheadMs,
    });
    await act(async () => {
      root?.render(createElement(DepthCameraStudioModal, { studio, open: true, onClose }));
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(playheadCalls.length).toBe(countBeforeSwitch);

    // 3. SVG labels >= 10px
    const svgTexts = modal.querySelectorAll("svg text");
    expect(svgTexts.length).toBeGreaterThan(0);
    for (const t of svgTexts) {
      expect(Number.parseFloat(t.getAttribute("font-size") ?? "0")).toBeGreaterThanOrEqual(10);
    }

    // 4. Matching primary pointerdown + pointerup closes strictly once (double click safe)
    await act(async () => {
      dispatchEvent(modal, "pointerdown", { pointerId: 20, button: 0 });
      dispatchEvent(modal, "pointerup", { pointerId: 20, button: 0 });
      dispatchEvent(modal, "pointerdown", { pointerId: 21, button: 0 });
      dispatchEvent(modal, "pointerup", { pointerId: 21, button: 0 });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 5. Reopen resets closing lock; Escape closes modal
    await act(async () => {
      root?.render(createElement(DepthCameraStudioModal, { studio, open: false, onClose }));
    });
    await act(async () => {
      root?.render(createElement(DepthCameraStudioModal, { studio, open: true, onClose }));
    });
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("S1/S3: TrackMatteStudioModal は二重背景ガード・スライダー中断先取り Escape・aria-pressed・再生停止を守る", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const playheadCalls: number[] = [];
    const studio = makeStudio({
      timeline: makeTimeline(3000),
      playheadMs: 0,
      setPlayheadMs: (ms) => playheadCalls.push(ms),
    });
    trackMatteStoreActions.openStudioModal("clip_a");
    trackMatteStoreActions.setClipTrackMatte(
      "clip_a",
      {
        matteClipId: "clip_b",
        mode: "alpha",
        featherPx: 2,
        hideMatteSource: true,
        enabled: true,
      },
      studio.timeline,
    );

    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(createElement(TrackMatteStudioModal, { studio }));
    });

    const modal = harness.container.querySelector('[data-testid="track-matte-studio-modal"]');
    expect(modal).not.toBeNull();
    const quickAlpha = harness.container.querySelector(
      '[data-testid="track-matte-quick-mode-alpha"]',
    );
    expect(quickAlpha?.getAttribute("aria-pressed")).toBe("true");
    const viewSplit = harness.container.querySelector(
      '[data-testid="track-matte-view-split_compare"]',
    );
    expect(viewSplit?.getAttribute("aria-pressed")).toBe("false");

    // Drag feather slider then press Escape -> cancels slider ONLY (modal remains open, 0 commit)
    const slider = must(
      harness.container.querySelector('[data-testid="track-matte-feather-slider"]'),
      "track-matte-feather-slider",
    );
    await act(async () => {
      dispatchEvent(slider, "pointerdown", { pointerId: 3, button: 0 });
      slider.value = "12";
      dispatchEvent(slider, "change", { target: slider });
      invokeTopModalEscapeHandler();
    });
    expect(
      harness.container.querySelector('[data-testid="track-matte-studio-modal"]'),
    ).not.toBeNull();
    expect(getTrackMatteState().clipMattes.clip_a?.featherPx).toBe(2);

    // Trailing change after Escape is suppressed
    await act(async () => {
      slider.value = "15";
      dispatchEvent(slider, "change", { target: slider });
    });
    expect(getTrackMatteState().clipMattes.clip_a?.featherPx).toBe(2);

    // Second Escape closes modal
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.querySelector('[data-testid="track-matte-studio-modal"]')).toBeNull();

    // Reopen, start playback, then close -> timer stopped
    await act(async () => {
      trackMatteStoreActions.openStudioModal("clip_a");
    });
    const playBtn = must(
      harness.container.querySelector('button[aria-label="プレビューを再生"]'),
      "track-matte play button",
    );
    await act(async () => {
      dispatchEvent(playBtn, "click");
    });
    await act(async () => {
      vi.advanceTimersByTime(160);
    });
    expect(playheadCalls.length).toBeGreaterThanOrEqual(2);
    const beforeClose = playheadCalls.length;
    await act(async () => {
      trackMatteStoreActions.closeStudioModal();
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(playheadCalls.length).toBe(beforeClose);
  });

  it("S2: SpeedRampPanel は SVG ドラッグ中断/Capture失敗/非有限座標・IME数値入力・disabled全遮断・no-op抑止を守る", async () => {
    const onChange = vi.fn();
    let cfg: SpeedRampConfig = applySpeedRampPreset("beat-freeze-hit", 4000);

    // 1. Unit-level action no-op & non-finite protection
    const actions = createSpeedRampPanelActions({
      clipId: "c1",
      sourceDurationMs: 4000,
      playheadOffsetMs: 1000,
      config: cfg,
      onChange,
    });
    actions.setInterpolation(cfg.interpolation);
    expect(onChange).toHaveBeenCalledTimes(0);
    actions.updatePoint(cfg.points[0].id, { speed: Number.NaN });
    expect(onChange).toHaveBeenCalledTimes(0);
    actions.updatePoint(cfg.points[0].id, { ease: cfg.points[0].ease });
    expect(onChange).toHaveBeenCalledTimes(0);
    actions.updateFreeze(cfg.freezes[0].id, { holdDurationMs: Number.POSITIVE_INFINITY });
    expect(onChange).toHaveBeenCalledTimes(0);

    // 2. Render with setPointerCapture throwing -> window fallback drag + Escape cancel (0 commits)
    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(SpeedRampPanel, {
          clipId: "c1",
          sourceDurationMs: 4000,
          playheadOffsetMs: 1000,
          config: cfg,
          onChange,
          onUndo: () => {},
          opsStatusMessage: "適用済み",
        }),
      );
    });

    const svg = must(
      harness.container.querySelector('[data-testid="speed-ramp-curve-svg"]'),
      "speed-ramp-curve-svg",
    );
    svg.captureThrows = true;
    svg.rect = { left: 0, top: 0, width: 320, height: 176, right: 320, bottom: 176 };
    const statusEl = harness.container.querySelector('[data-testid="speed-ramp-ops-status"]');
    expect(statusEl?.getAttribute("role")).toBe("status");

    // SVG texts all >= 10px
    for (const t of svg.querySelectorAll("text")) {
      expect(Number.parseFloat(t.getAttribute("font-size") ?? "0")).toBeGreaterThanOrEqual(10);
    }

    const pt = must(
      svg.querySelector(`[data-speed-point-id="${cfg.points[0].id}"]`),
      "speed point",
    );
    await act(async () => {
      dispatchEvent(pt, "pointerdown", { pointerId: 7, button: 0, clientX: 60, clientY: 80 });
      harness.dispatchWindow("pointermove", { pointerId: 7, clientX: 120, clientY: 40 });
      harness.dispatchWindow("pointermove", { pointerId: 7, clientX: Number.NaN, clientY: 40 });
      // Escape cancels without committing
      harness.dispatchWindow("keydown", { key: "Escape" });
    });
    expect(onChange).toHaveBeenCalledTimes(0);

    // Drag & release via window pointerup commits exactly once
    await act(async () => {
      dispatchEvent(pt, "pointerdown", { pointerId: 8, button: 0, clientX: 60, clientY: 80 });
      harness.dispatchWindow("pointermove", { pointerId: 8, clientX: 150, clientY: 45 });
      harness.dispatchWindow("pointerup", { pointerId: 8, clientX: 150, clientY: 45 });
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    onChange.mockClear();

    // 3. DraftNumericInput: partial typing ("3" toward "300") does NOT eagerly clamp; IME ignored; Escape cancels; Enter commits once
    const holdInput = must(
      harness.container.querySelector('[data-testid="speed-ramp-freeze-hold-input"]'),
      "speed-ramp-freeze-hold-input",
    );
    await act(async () => {
      holdInput.focus();
      dispatchEvent(holdInput, "focus");
      holdInput.value = "3";
      dispatchEvent(holdInput, "change", { target: holdInput });
    });
    expect(holdInput.value).toBe("3");
    await act(async () => {
      dispatchEvent(holdInput, "keydown", { key: "Escape", isComposing: true, keyCode: 229 });
    });
    expect(holdInput.value).toBe("3");
    await act(async () => {
      dispatchEvent(holdInput, "keydown", { key: "Escape" });
    });
    expect(holdInput.value).toBe("1000");

    // Speed point numeric input: Enter commits once even if blur fires after
    const ptSpeedInput = must(
      harness.container.querySelector('input[aria-label$="の速度倍率"]'),
      "point speed input",
    );
    await act(async () => {
      ptSpeedInput.focus();
      dispatchEvent(ptSpeedInput, "focus");
      ptSpeedInput.value = "2.5";
      dispatchEvent(ptSpeedInput, "change", { target: ptSpeedInput });
      dispatchEvent(ptSpeedInput, "keydown", { key: "Enter", isComposing: true, keyCode: 229 });
    });
    expect(onChange).toHaveBeenCalledTimes(0);
    await act(async () => {
      dispatchEvent(ptSpeedInput, "keydown", { key: "Enter" });
      dispatchEvent(ptSpeedInput, "blur");
    });
    expect(onChange).toHaveBeenCalledTimes(1);

    // 4. Disabled state disables ALL buttons & inputs (including row inputs/buttons)
    const disabledHtml = renderToStaticMarkup(
      createElement(SpeedRampPanel, {
        clipId: "c1",
        sourceDurationMs: 4000,
        playheadOffsetMs: 1000,
        config:
          createDefaultSpeedRampConfig().points.length > 0 ? createDefaultSpeedRampConfig() : cfg,
        onChange: () => {},
        disabled: true,
      }),
    );
    const controlTags = disabledHtml.match(/<(button|input)\b[^>]*>/g) ?? [];
    expect(controlTags.length).toBeGreaterThan(0);
    for (const tag of controlTags) {
      expect(tag).toContain('disabled=""');
      expect(tag).toContain("disabled:opacity-100");
      expect(tag).toContain("disabled:bg-[var(--select-bg-disabled)]");
    }
    cfg = createDefaultSpeedRampConfig();
  });

  it("S4: CompoundSequenceBar は名称変更 IME/Esc取消/Enter重複防止/同一名no-op・プリセットメニューLIFO閉鎖を守る", async () => {
    const onRenameSequence = vi.fn();
    const state = getCompoundSequenceState();
    const activeId = state.activeSequenceId;
    const origName = must(
      state.sequences.find((s) => s.id === activeId)?.name,
      "active sequence name",
    );
    const outerEsc = vi.fn();
    const unregOuter = registerModalEscapeHandler(outerEsc);

    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(createElement(CompoundSequenceBar, { state, onRenameSequence }));
    });

    // Open rename input via pencil button
    const renameBtn = must(
      harness.container.querySelector(`button[aria-label="${origName} の名前を変更"]`),
      "rename button",
    );
    await act(async () => {
      dispatchEvent(renameBtn, "click");
    });
    const input = must(
      harness.container.querySelector('input[aria-label="シーケンス名を変更"]'),
      "rename input",
    );

    // IME Enter/Escape ignored
    await act(async () => {
      input.value = "日本語テスト";
      dispatchEvent(input, "change", { target: input });
      dispatchEvent(input, "keydown", { key: "Enter", isComposing: true, keyCode: 229 });
      dispatchEvent(input, "keydown", { key: "Escape", isComposing: true, keyCode: 229 });
    });
    expect(onRenameSequence).toHaveBeenCalledTimes(0);

    // Non-composing Escape cancels & trailing blur does NOT commit
    await act(async () => {
      dispatchEvent(input, "keydown", { key: "Escape" });
      dispatchEvent(input, "blur");
    });
    expect(onRenameSequence).toHaveBeenCalledTimes(0);

    // Identical trimmed name is no-op
    const renameBtn2 = must(
      harness.container.querySelector(`button[aria-label="${origName} の名前を変更"]`),
      "rename button 2",
    );
    await act(async () => {
      dispatchEvent(renameBtn2, "click");
    });
    const input2 = must(
      harness.container.querySelector('input[aria-label="シーケンス名を変更"]'),
      "rename input 2",
    );
    await act(async () => {
      input2.value = `  ${origName}  `;
      dispatchEvent(input2, "change", { target: input2 });
      dispatchEvent(input2, "keydown", { key: "Enter" });
      dispatchEvent(input2, "blur");
    });
    expect(onRenameSequence).toHaveBeenCalledTimes(0);

    // New name commits strictly once on Enter + trailing blur
    const renameBtn3 = must(
      harness.container.querySelector(`button[aria-label="${origName} の名前を変更"]`),
      "rename button 3",
    );
    await act(async () => {
      dispatchEvent(renameBtn3, "click");
    });
    const input3 = must(
      harness.container.querySelector('input[aria-label="シーケンス名を変更"]'),
      "rename input 3",
    );
    await act(async () => {
      input3.value = "予告編A";
      dispatchEvent(input3, "change", { target: input3 });
      dispatchEvent(input3, "keydown", { key: "Enter" });
      dispatchEvent(input3, "blur");
    });
    expect(onRenameSequence).toHaveBeenCalledTimes(1);
    expect(onRenameSequence).toHaveBeenCalledWith(activeId, "予告編A");

    // Preset menu closes on Escape (LIFO) without firing outer modal escape, and clamps left within 390px viewport
    const addBtn = must(
      harness.container.querySelector('[data-testid="add-sequence-preset-btn"]'),
      "add-sequence-preset-btn",
    );
    const prevInnerWidth = (harness.window as Record<string, unknown>).innerWidth;
    (harness.window as Record<string, unknown>).innerWidth = 390;
    const presetWrap = addBtn.parentNode as TestElement;
    presetWrap.rect = { left: 240, top: 0, width: 115, height: 24, right: 355, bottom: 24 };
    await act(async () => {
      dispatchEvent(addBtn, "click");
    });
    const dropdown = must(
      harness.container.querySelector('[data-testid="sequence-preset-dropdown"]'),
      "sequence-preset-dropdown",
    );
    const leftOffset = Number.parseFloat(dropdown.style.left ?? "0");
    expect(presetWrap.rect.left + leftOffset).toBeGreaterThanOrEqual(8);
    expect(presetWrap.rect.left + leftOffset + 290).toBeLessThanOrEqual(382);
    (harness.window as Record<string, unknown>).innerWidth = prevInnerWidth;
    await act(async () => {
      invokeTopModalEscapeHandler();
    });
    expect(harness.container.querySelector('[data-testid="sequence-preset-dropdown"]')).toBeNull();
    expect(outerEsc).toHaveBeenCalledTimes(0);

    unregOuter();
  });

  it("S5: PreviewCacheDiagnosticsPanel は二重背景ガード・Escape・非同期連打防止・遅延応答破棄・role=status/alert 分離を守る", async () => {
    const timeline = makeTimeline(6000);
    const plan = buildLocalPreviewCachePlan({ timeline, scale: "half" });
    const onClose = vi.fn();
    let resolveReinspect!: () => void;
    let rejectBench!: (err: Error) => void;

    const onReinspectCache = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveReinspect = res;
        }),
    );
    const onRunBenchmark = vi.fn(
      () =>
        new Promise<void>((_res, rej) => {
          rejectBench = rej;
        }),
    );

    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(PreviewCacheDiagnosticsPanel, {
          open: true,
          onClose,
          timeline,
          plan,
          onReinspectCache,
          onRunBenchmark,
        }),
      );
    });

    const modal = must(
      harness.container.querySelector('[data-testid="preview-cache-diagnostics-panel"]'),
      "preview-cache-diagnostics-panel",
    );
    expect(modal.getAttribute("aria-modal")).toBe("true");
    expect(
      harness.container
        .querySelector('[data-testid="cache-profile-short-button"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");

    // Start async reinspect -> double click & same-tick profile switch ignored, Escape & backdrop blocked while busy
    const reinspectBtn = must(
      harness.container.querySelector('[data-testid="cache-diagnostics-reinspect-button"]'),
      "reinspect button",
    );
    const shortBtn = must(
      harness.container.querySelector('[data-testid="cache-profile-short-button"]'),
      "shortBtn",
    );
    const longBtnDuringBusy = must(
      harness.container.querySelector('[data-testid="cache-profile-long-button"]'),
      "longBtnDuringBusy",
    );
    await act(async () => {
      dispatchEvent(reinspectBtn, "click");
      dispatchEvent(reinspectBtn, "click");
      dispatchEvent(longBtnDuringBusy, "click");
      invokeTopModalEscapeHandler();
      dispatchEvent(modal, "pointerdown", { pointerId: 5, button: 0 });
      dispatchEvent(modal, "pointerup", { pointerId: 5, button: 0 });
    });
    expect(onReinspectCache).toHaveBeenCalledTimes(1);
    expect(onRunBenchmark).toHaveBeenCalledTimes(0);
    expect(shortBtn.getAttribute("aria-pressed")).toBe("true");
    expect(longBtnDuringBusy.getAttribute("aria-pressed")).toBe("false");
    expect(onClose).toHaveBeenCalledTimes(0);

    // Resolve -> role="status" banner appears
    await act(async () => {
      resolveReinspect();
      await Promise.resolve();
    });
    expect(
      harness.container
        .querySelector('[data-testid="cache-diagnostics-status-banner"]')
        ?.getAttribute("role"),
    ).toBe("status");

    // Benchmark rejection -> role="alert" banner appears
    const longBtn = must(
      harness.container.querySelector('[data-testid="cache-profile-long-button"]'),
      "longBtn",
    );
    await act(async () => {
      dispatchEvent(longBtn, "click");
    });
    await act(async () => {
      rejectBench(new Error("計測タイムアウト"));
      await Promise.resolve();
    });
    const alertBanner = harness.container.querySelector(
      '[data-testid="cache-diagnostics-error-banner"]',
    );
    expect(alertBanner?.getAttribute("role")).toBe("alert");
    expect(alertBanner?.textContent).toContain("計測タイムアウト");

    // Close modal via matching primary backdrop click
    await act(async () => {
      dispatchEvent(modal, "pointerdown", { pointerId: 6, button: 0 });
      dispatchEvent(modal, "pointerup", { pointerId: 6, button: 0 });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Stale async settlement after close must not crash or mutate
    let resolveStale!: () => void;
    const onStale = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveStale = res;
        }),
    );
    await act(async () => {
      root?.render(
        createElement(PreviewCacheDiagnosticsPanel, {
          open: true,
          onClose,
          timeline: makeTimeline(6000, "proj-b"),
          plan,
          onReinspectCache: onStale,
        }),
      );
    });
    const reinspectBtn2 = must(
      harness.container.querySelector('[data-testid="cache-diagnostics-reinspect-button"]'),
      "reinspectBtn2",
    );
    await act(async () => {
      dispatchEvent(reinspectBtn2, "click");
    });
    await act(async () => {
      root?.render(
        createElement(PreviewCacheDiagnosticsPanel, {
          open: false,
          onClose,
          timeline: makeTimeline(6000, "proj-b"),
          plan,
          onReinspectCache: onStale,
        }),
      );
      resolveStale();
      await Promise.resolve();
    });
    expect(
      harness.container.querySelector('[data-testid="preview-cache-diagnostics-panel"]'),
    ).toBeNull();
  });

  it("S6: 対象 5 ファイルは 10px 未満文字・低不透明度 disabled・半透明行背景を含まず Dark/Light WCAG AA (>=4.5:1) を満たす", () => {
    for (const rel of TARGET_FILES) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf-8");
      expect(src, `${rel} text-[<10px]`).not.toMatch(/text-\[(?:[6789](?:\.\d+)?px)\]/);
      expect(src, `${rel} fontSize="<10"`).not.toMatch(/fontSize="(?:[1-9](?:\.\d+)?)"/);
      expect(src, `${rel} disabled:opacity-<100`).not.toMatch(/disabled:opacity-(?:[1-9]\d?)\b/);
    }

    const css = fs.readFileSync(path.join(ROOT, "src/styles/theme.css"), "utf-8");
    const dark = extractCssBlockVars(css, ":root {");
    const light = extractCssBlockVars(css, '[data-theme="light"] {');

    const checks: Array<[string, Record<string, string>, string, string, string]> = [
      ["Dark", dark, "--btn-danger-fg", "--btn-danger-bg", "--bg-panel"],
      ["Light", light, "--btn-danger-fg", "--btn-danger-bg", "--bg-panel"],
      ["Dark", dark, "--compound-error-fg", "--compound-error-bg", "--bg-subbar"],
      ["Light", light, "--compound-error-fg", "--compound-error-bg", "--bg-subbar"],
      ["Dark", dark, "--tone-emerald-fg", "--tone-emerald-bg", "--bg-popover"],
      ["Light", light, "--tone-emerald-fg", "--tone-emerald-bg", "--bg-popover"],
    ];
    for (const [label, vars, fgKey, bgKey, baseKey] of checks) {
      const base = parseHex(vars[baseKey]);
      const bg = compositeRgba(vars[bgKey], base);
      const fg = parseHex(vars[fgKey]);
      expect(contrastRatio(fg, bg), `${label} ${fgKey} on ${bgKey}`).toBeGreaterThanOrEqual(4.5);
    }

    // SpeedRamp SVG fixed dark plot ticks & freeze badge
    expect(contrastRatio(parseHex("#9aa4b6"), parseHex("#15181e"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(parseHex("#c8d1e0"), parseHex("#15181e"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(parseHex("#7dd3fc"), parseHex("#0f172a"))).toBeGreaterThanOrEqual(4.5);
  });
});
