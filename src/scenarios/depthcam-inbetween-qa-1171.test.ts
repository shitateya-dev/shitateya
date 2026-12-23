import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  useStudioShortcuts,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  InbetweenEvalStudioModal,
  InbetweenFrameCanvasSvg,
} from "../features/photo/InbetweenEvalStudioModal";
import {
  INBETWEEN_REPORT_FORMAT,
  INBETWEEN_REPORT_VERSION,
  INBETWEEN_SAVED_REPORTS_STORAGE_KEY,
} from "../features/photo/inbetweenEvalExport";
import { getInbetweenEvalState, inbetweenEvalActions } from "../features/photo/inbetweenEvalStore";
import { DepthCameraStudioModal } from "../features/timeline/DepthCameraStudioModal";
import {
  DEPTH_CAMERA_PACK_SCHEMA,
  DEPTH_CAMERA_STORAGE_KEY,
  MAX_DEPTH_CAMERA_PRESETS,
} from "../features/timeline/depthCameraPresetStore";
import { depthCameraStoreActions } from "../features/timeline/depthCameraStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

// ---------------------------------------------------------------------------
// Minimal real DOM + capture-phase event harness (React 19 createRoot + act)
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
    child.ownerDocument = this.ownerDocument;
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
    node.ownerDocument = this.ownerDocument;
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

let clickedAnchors: Array<{ href: string; download: string }> = [];

class TestElement extends TestNode {
  tagName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  href = "";
  download = "";
  open = false;
  tabIndex = 0;
  className = "";
  id = "";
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
    if (name === "href") this.href = s;
    if (name === "download") this.download = s;
    if (name === "disabled") this.disabled = true;
    if (name === "checked") this.checked = true;
    if (name === "open") this.open = true;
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
    if (name === "open") this.open = false;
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
  click() {
    if (this.tagName === "A") {
      clickedAnchors.push({ href: this.href, download: this.download });
      return;
    }
    dispatchEvent(this, "click");
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  setPointerCapture(pointerId: number) {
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
    dispatchEvent(this, "blur", {}, { bubbles: false });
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
        const val =
          attr === "type" ? (el.getAttribute(attr) ?? (el.type || null)) : el.getAttribute(attr);
        if (val === null) return false;
        if (!op) return true;
        if (op === "=") return val === expected;
        if (op === "$=") return val.endsWith(expected);
        if (op === "^=") return val.startsWith(expected);
        return false;
      }
      if (selector === "svg text") return el.tagName === "text";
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
  visibilityState: "visible" | "hidden" = "visible";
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
  dispatchVisibility(state: "visible" | "hidden") {
    this.visibilityState = state;
    for (const fn of this.getListeners("visibilitychange", false)) {
      fn({ type: "visibilitychange", target: this });
    }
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
    repeat: false,
    keyCode: 0,
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    code: "",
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
    toggle: "onToggle",
  };
  const propName = EVENT_PROP_MAP[type] ?? `on${type.charAt(0).toUpperCase()}${type.slice(1)}`;
  const pathNodes: TestElement[] = [];
  let cur: TestNode | null = target;
  while (cur) {
    if (cur instanceof TestElement) pathNodes.unshift(cur);
    cur = cur.parentNode;
  }
  const bubbleList = bubbles ? [...pathNodes].reverse() : [target];
  for (const node of bubbleList) {
    if (stopped) break;
    ev.currentTarget = node;
    const handler = getReactProps(node)[propName];
    if (typeof handler === "function") handler(ev);
  }
  return ev;
}

function setInputValue(el: TestElement, value: string) {
  el.value = value;
  const props = getReactProps(el);
  if (typeof props.onChange === "function") {
    props.onChange({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
    });
  }
}

interface Harness {
  document: TestDocument;
  window: Record<string, unknown>;
  container: TestElement;
  localStorage: Storage;
  dispatchWindow: (type: string, extra?: Record<string, unknown>) => Record<string, unknown>;
  cleanup: () => void;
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
    key(idx: number) {
      return Array.from(map.keys())[idx] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, val: string) {
      map.set(key, val);
    },
  };
}

function setupDom(): Harness {
  clickedAnchors = [];
  const doc = new TestDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const memStorage = createMemoryStorage();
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
    setTimeout: (...args: Parameters<typeof globalThis.setTimeout>) =>
      globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof globalThis.clearTimeout>) =>
      globalThis.clearTimeout(...args),
  };
  doc.defaultView = win;

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevHtml = (globalThis as Record<string, unknown>).HTMLElement;
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;

  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).Node = TestNode;
  (globalThis as Record<string, unknown>).HTMLElement = TestElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).localStorage = memStorage;

  return {
    document: doc,
    window: win,
    container,
    localStorage: memStorage,
    dispatchWindow(type: string, extra: Record<string, unknown> = {}) {
      let stopped = false;
      let immediateStopped = false;
      let defaultPrevented = false;
      const ev: Record<string, unknown> = {
        type,
        target: doc.activeElement ?? doc.body,
        isComposing: false,
        repeat: false,
        keyCode: 0,
        pointerId: 1,
        clientX: 0,
        clientY: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        code: "",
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
          immediateStopped = true;
          stopped = true;
        },
        nativeEvent: null as unknown,
        ...extra,
      };
      ev.nativeEvent = ev;
      const entries = [...(winListeners.get(type) ?? [])];
      for (const e of entries.filter((x) => x.capture)) {
        if (immediateStopped) break;
        e.fn(ev);
      }
      if (!stopped) {
        for (const e of entries.filter((x) => !x.capture)) {
          if (immediateStopped) break;
          e.fn(ev);
        }
      }
      return ev;
    },
    cleanup() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtml;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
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
  projectId = "proj-1171",
  duplicateIds = false,
): TimelineSnapshotDto_Serialize {
  const clipA = {
    id: "clip_a",
    name: "背景・建物",
    sourcePath: "/tmp/a.mp4",
    startMs: 0,
    durationMs: 6000,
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
  };
  const clipB = {
    ...clipA,
    id: duplicateIds ? "clip_a" : "clip_b",
    name: "人物・主役",
  };
  return {
    projectId,
    width: 1280,
    height: 720,
    fps: 30,
    totalDurationMs: 6000,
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
        clips: [clipA, clipB],
      },
    ],
    subtitleCues: [],
    markers: [],
  } as unknown as TimelineSnapshotDto_Serialize;
}

function makeStudio(overrides: Partial<StudioStateController> = {}): StudioStateController {
  const tl = overrides.timeline ?? makeTimeline();
  return {
    project: { id: tl.projectId ?? "proj-1171", name: "QA 1171" },
    timeline: tl,
    selectedClipId: "clip_a",
    playheadMs: 0,
    exportModalOpen: false,
    loadedImages: new Map(),
    setPlayheadMs: vi.fn(),
    ...overrides,
  } as unknown as StudioStateController;
}

function ShortcutHost(props: { studio: StudioStateController; children?: React.ReactNode }) {
  useStudioShortcuts(props.studio, { activeStudioMode: "timeline" });
  return createElement("div", null, props.children);
}

describe("Issue #1171: DepthCameraStudioModal & InbetweenEvalStudioModal 徹底 UX・安全性 QA", () => {
  let harness: Harness;
  let root: Root | null = null;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let origClipboardDesc: PropertyDescriptor | undefined;
  let origCreateObjectUrl: typeof URL.createObjectURL | undefined;
  let origRevokeObjectUrl: typeof URL.revokeObjectURL | undefined;
  let origFileReader: unknown;

  beforeEach(() => {
    harness = setupDom();
    depthCameraStoreActions.reset();
    inbetweenEvalActions.resetAllForTest(true);
    origClipboardDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
    origCreateObjectUrl = URL.createObjectURL;
    origRevokeObjectUrl = URL.revokeObjectURL;
    origFileReader = (globalThis as Record<string, unknown>).FileReader;
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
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
    if (origClipboardDesc) {
      Object.defineProperty(globalThis.navigator, "clipboard", origClipboardDesc);
    } else {
      Reflect.deleteProperty(globalThis.navigator, "clipboard");
    }
    if (origCreateObjectUrl) URL.createObjectURL = origCreateObjectUrl;
    if (origRevokeObjectUrl) URL.revokeObjectURL = origRevokeObjectUrl;
    if (origFileReader !== undefined) {
      (globalThis as Record<string, unknown>).FileReader = origFileReader;
    } else {
      Reflect.deleteProperty(globalThis as Record<string, unknown>, "FileReader");
    }
    const unexpectedErrors = consoleErrorSpy.mock.calls.filter((args: unknown[]) => {
      const msg = args.map((a: unknown) => String(a)).join(" ");
      return msg.includes("key") || msg.includes("act(") || msg.length > 0;
    });
    consoleErrorSpy.mockRestore();
    harness.cleanup();
    vi.useRealTimers();
    expect(
      unexpectedErrors,
      `Unexpected console.error calls: ${JSON.stringify(unexpectedErrors)}`,
    ).toEqual([]);
  });

  it("S1: 端数 px・10px 未満・禁止ホバー色・生 window keydown を排除し、凡例折り返しと時間 text 入力を備える", () => {
    const depthSrc = fs.readFileSync(
      path.join(ROOT, "src/features/timeline/DepthCameraStudioModal.tsx"),
      "utf8",
    );
    const inbetweenSrc = fs.readFileSync(
      path.join(ROOT, "src/features/photo/InbetweenEvalStudioModal.tsx"),
      "utf8",
    );

    for (const [name, src] of [
      ["DepthCameraStudioModal", depthSrc],
      ["InbetweenEvalStudioModal", inbetweenSrc],
    ] as const) {
      expect(src, `${name} fractional font`).not.toMatch(/text-\[\d+\.\d+px\]/);
      expect(src, `${name} <10px font`).not.toMatch(/text-\[[0-9]px\]/);
      expect(src, `${name} status-danger hover`).not.toContain("hover:text-[var(--status-danger)]");
      expect(src, `${name} raw window keydown`).not.toMatch(
        /window\.addEventListener\(\s*["']keydown["']/,
      );
    }

    expect(depthSrc).toContain("flex-wrap items-center justify-between gap-x-2 gap-y-0.5");
    expect(depthSrc).toContain('whitespace-nowrap">緑帯＝ピントが合う範囲</span>');
    expect(inbetweenSrc).toContain('inputMode="decimal"');
    expect(inbetweenSrc).not.toContain('type="number"');
  });

  it("S2: DepthCameraStudioModal 単行入力制御文字/バイト上限・IME・JSONデコード後検査・0件取込下書き保持", async () => {
    const studio = makeStudio();
    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(createElement(DepthCameraStudioModal, { studio, open: true, onClose: vi.fn() }));
    });

    // Open presets drawer
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-presets-drawer-toggle"]'),
          "presets toggle",
        ),
        "click",
      );
    });
    const nameInput = must(
      harness.container.querySelector('[data-testid="depth-preset-name-input"]'),
      "name input",
    );
    const memoInput = must(
      harness.container.querySelector('[data-testid="depth-preset-memo-input"]'),
      "memo input",
    );
    const saveBtn = must(
      harness.container.querySelector('[data-testid="depth-preset-save-btn"]'),
      "save btn",
    );

    // 1. Blank / control chars (C0/C1/DEL/\u2028/\u2029/\uFEFF) / char limit / UTF-8 byte limit
    const badNames = [
      "   ",
      "テスト\u0007",
      "テスト\u0085",
      "テスト\u007f",
      "テスト\u2028",
      "テスト\u2029",
      "テスト\uFEFF",
      "あ".repeat(49),
    ];
    for (const bad of badNames) {
      await act(async () => {
        setInputValue(nameInput, bad);
      });
      await act(async () => {
        dispatchEvent(saveBtn, "click");
      });
      const fb = must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "feedback",
      );
      expect(fb.getAttribute("role")).toBe("alert");
      expect(fb.getAttribute("aria-live")).toBe("assertive");
      expect(nameInput.value).toBe(bad);
      expect(
        harness.container.querySelectorAll('[data-testid="depth-custom-preset-card"]'),
      ).toHaveLength(0);
    }

    // Memo control char & length rejection preserves draft
    await act(async () => {
      setInputValue(nameInput, "正常設定");
      setInputValue(memoInput, "メモ\u0085異常");
    });
    await act(async () => {
      dispatchEvent(saveBtn, "click");
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");
    expect(memoInput.value).toBe("メモ\u0085異常");

    // IME / repeat Enter does NOT save
    await act(async () => {
      setInputValue(nameInput, "変換中設定");
      setInputValue(memoInput, "");
      dispatchEvent(nameInput, "keydown", { key: "Enter", isComposing: true });
      dispatchEvent(nameInput, "keydown", { key: "Enter", keyCode: 229 });
      dispatchEvent(nameInput, "keydown", { key: "Enter", repeat: true });
    });
    expect(
      harness.container.querySelectorAll('[data-testid="depth-custom-preset-card"]'),
    ).toHaveLength(0);

    // Valid Enter + same-tick double click saves exactly once
    await act(async () => {
      setInputValue(nameInput, "正常保存");
      setInputValue(memoInput, "");
    });
    await act(async () => {
      dispatchEvent(saveBtn, "click");
      dispatchEvent(saveBtn, "click");
    });
    expect(
      harness.container.querySelectorAll('[data-testid="depth-custom-preset-card"]'),
    ).toHaveLength(1);
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("status");

    // 2. Open share drawer & test JSON import boundaries
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-share-drawer-toggle"]'),
          "share toggle",
        ),
        "click",
      );
    });
    const shareArea = must(
      harness.container.querySelector('[data-testid="depth-share-textarea"]'),
      "share textarea",
    );
    const importBtn = must(
      harness.container.querySelector('[data-testid="depth-import-json"]'),
      "import btn",
    );

    // Pretty-printed valid JSON with \n \t \r spaces -> NO false warning!
    const prettyValid = JSON.stringify(
      {
        schema: DEPTH_CAMERA_PACK_SCHEMA,
        presets: [
          {
            name: "整形済み見本",
            memo: "改行テスト",
            favorite: false,
            camera: {
              enabled: true,
              cameraPosition: [0, 0, 5],
              cameraTarget: [0, 0, 0],
              cameraFovYDeg: 45,
              cameraRollDeg: 0,
              dofEnabled: true,
              dofFocusDistance: 5,
              dofFocusRange: 1,
              dofBlurRadius: 6,
              dofFocusMode: "follow_clip",
              dofFocusTargetLayerIndex: null,
              cameraKeyframes: [],
              focusKeyframes: [],
            },
            planes: [{ layerIndex: 0, depthZ: -2 }],
          },
        ],
      },
      null,
      "\t",
    ).replace(/\n/g, "\r\n");
    await act(async () => {
      setInputValue(shareArea, prettyValid);
    });
    await act(async () => {
      dispatchEvent(importBtn, "click");
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("status");
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-presets-drawer-toggle"]'),
          "presets toggle",
        ),
        "click",
      );
    });
    expect(
      harness.container.querySelectorAll('[data-testid="depth-custom-preset-card"]'),
    ).toHaveLength(2);
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-share-drawer-toggle"]'),
          "share toggle",
        ),
        "click",
      );
    });
    const shareAreaAfter = must(
      harness.container.querySelector('[data-testid="depth-share-textarea"]'),
      "share textarea",
    );
    const importBtnAfter = must(
      harness.container.querySelector('[data-testid="depth-import-json"]'),
      "import btn",
    );

    // Decoded control chars in string value AND object key -> rejected, draft preserved!
    const ctrlValJson = `{"schema":"${DEPTH_CAMERA_PACK_SCHEMA}","presets":[{"name":"bad\\u0007val","camera":{"enabled":true},"planes":[]}]}`;
    const ctrlKeyJson = `{"schema":"${DEPTH_CAMERA_PACK_SCHEMA}","bad\\u0085key":1,"presets":[]}`;
    const ctrlSepJson = `{"schema":"${DEPTH_CAMERA_PACK_SCHEMA}","presets":[{"name":"bad\\u2028sep","camera":{"enabled":true},"planes":[]}]}`;
    const oversizedJson = JSON.stringify({
      schema: DEPTH_CAMERA_PACK_SCHEMA,
      pad: "a".repeat(520 * 1024),
      presets: [],
    });
    const zeroPresetsJson = JSON.stringify({ schema: DEPTH_CAMERA_PACK_SCHEMA, presets: [] });

    for (const badJson of [
      ctrlValJson,
      ctrlKeyJson,
      ctrlSepJson,
      oversizedJson,
      "{broken",
      zeroPresetsJson,
    ]) {
      await act(async () => {
        setInputValue(shareAreaAfter, badJson);
      });
      await act(async () => {
        dispatchEvent(importBtnAfter, "click");
      });
      const fb = must(harness.container.querySelector('[data-testid="depth-tool-feedback"]'), "fb");
      expect(fb.getAttribute("role")).toBe("alert");
      expect(fb.getAttribute("aria-live")).toBe("assertive");
      expect(shareAreaAfter.value).toBe(badJson);
    }

    // 0-item skip (duplicate name with policy=skip) -> alert + draft preserved
    await act(async () => {
      setInputValue(shareAreaAfter, prettyValid);
    });
    await act(async () => {
      dispatchEvent(importBtnAfter, "click");
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");
    expect(shareAreaAfter.value).toBe(prettyValid);
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-presets-drawer-toggle"]'),
          "presets toggle",
        ),
        "click",
      );
    });
    expect(
      harness.container.querySelectorAll('[data-testid="depth-custom-preset-card"]'),
    ).toHaveLength(2);

    // Playhead slider rejects empty / NaN / Infinity
    const setPlayheadMs = vi.fn();
    await act(async () => {
      root?.render(
        createElement(DepthCameraStudioModal, {
          studio: makeStudio({ setPlayheadMs }),
          open: true,
          onClose: vi.fn(),
        }),
      );
    });
    const slider = must(
      harness.container.querySelector('[data-testid="depth-modal-playhead-slider"]'),
      "playhead slider",
    );
    await act(async () => {
      setInputValue(slider, "");
      setInputValue(slider, "NaN");
      setInputValue(slider, "Infinity");
    });
    expect(setPlayheadMs).not.toHaveBeenCalled();

    // 100-preset cap full skip returns alert
    const fullPresets = Array.from({ length: MAX_DEPTH_CAMERA_PRESETS }, (_, idx) => ({
      id: `usr_dc_${idx + 1}`,
      name: `上限設定${idx + 1}`,
      memo: "",
      favorite: false,
      camera: {
        enabled: true,
        cameraPosition: [0, 0, 5],
        cameraTarget: [0, 0, 0],
        cameraFovYDeg: 45,
        cameraRollDeg: 0,
        dofEnabled: true,
        dofFocusDistance: 5,
        dofFocusRange: 1,
        dofBlurRadius: 6,
        dofFocusMode: "follow_clip",
        dofFocusTargetLayerIndex: null,
        cameraKeyframes: [],
        focusKeyframes: [],
      },
      planes: [],
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
    }));
    harness.localStorage.setItem(DEPTH_CAMERA_STORAGE_KEY, JSON.stringify(fullPresets));
    await act(async () => {
      root?.unmount();
      root = createRoot(harness.container as unknown as Element);
      root.render(createElement(DepthCameraStudioModal, { studio, open: true, onClose: vi.fn() }));
    });
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-share-drawer-toggle"]'),
          "share toggle",
        ),
        "click",
      );
    });
    const fullShareArea = must(
      harness.container.querySelector('[data-testid="depth-share-textarea"]'),
      "share area",
    );
    await act(async () => {
      setInputValue(fullShareArea, prettyValid);
    });
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="depth-import-json"]'), "import btn"),
        "click",
      );
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");
  });

  it("S2: DepthCameraStudioModal コピー失敗通知・タイマー解除・遅延URL解放・同一ティック正当連続操作・重複keyゼロ", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:mock-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    // Seed duplicate keyframes & duplicate clip IDs to verify zero React duplicate-key warnings
    depthCameraStoreActions.updateCamera({
      enabled: true,
      cameraKeyframes: [
        {
          timeMs: 0,
          position: [0, 0, 5],
          target: [0, 0, 0],
          fovYDeg: 45,
          rollDeg: 0,
          easing: "linear",
        },
        {
          timeMs: 0,
          position: [1, 0, 5],
          target: [0, 0, 0],
          fovYDeg: 45,
          rollDeg: 0,
          easing: "linear",
        },
      ],
      focusKeyframes: [
        {
          timeMs: 100,
          focusDistance: 5,
          focusRange: 1,
          blurRadius: 6,
          focusTargetClipId: null,
          easing: "linear",
        },
        {
          timeMs: 100,
          focusDistance: 6,
          focusRange: 1,
          blurRadius: 4,
          focusTargetClipId: null,
          easing: "linear",
        },
      ],
    });

    const studio = makeStudio({ timeline: makeTimeline("proj-dup", true) });
    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(createElement(DepthCameraStudioModal, { studio, open: true, onClose: vi.fn() }));
    });
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-share-drawer-toggle"]'),
          "share toggle",
        ),
        "click",
      );
    });

    // Same-tick legitimate sequential export -> copy works!
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const mdBtn = must(
      harness.container.querySelector('[data-testid="depth-export-md"]'),
      "md btn",
    );
    const copyBtn = must(
      harness.container.querySelector('[data-testid="depth-share-copy"]'),
      "copy btn",
    );
    const dlBtn = must(
      harness.container.querySelector('[data-testid="depth-share-download"]'),
      "dl btn",
    );

    // Same-tick double export (md + dl) is suppressed to 1 call, while different action (export -> copy) works!
    await act(async () => {
      dispatchEvent(mdBtn, "click");
      dispatchEvent(dlBtn, "click");
      await Promise.resolve();
    });
    expect(clickedAnchors).toHaveLength(0);
    const shareArea = must(
      harness.container.querySelector('[data-testid="depth-share-textarea"]'),
      "share textarea",
    );
    expect(shareArea.value.length).toBeGreaterThan(0);

    // Separate tick download executes cleanly with delayed revoke
    await act(async () => {
      dispatchEvent(dlBtn, "click");
      await Promise.resolve();
    });
    expect(clickedAnchors).toHaveLength(1);
    expect(createdUrls).toHaveLength(1);
    expect(revokedUrls).toHaveLength(0);

    // Truly same-tick legitimate sequential operations across distinct actions (export -> copy)
    await act(async () => {
      dispatchEvent(mdBtn, "click");
      dispatchEvent(copyBtn, "click");
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("status");

    // Clipboard undefined -> error alert (no fake success!) and stays visible past auto-clear timer
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    await act(async () => {
      dispatchEvent(copyBtn, "click");
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb still visible after timer",
      ).getAttribute("role"),
    ).toBe("alert");

    // Clipboard reject -> error alert
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    await act(async () => {
      dispatchEvent(copyBtn, "click");
      await Promise.resolve();
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    // Unmounting flushes pending delayed revoke immediately
    await act(async () => {
      root?.unmount();
      root = null;
    });
    expect(revokedUrls).toEqual(createdUrls);
  });

  it("S2: DepthCameraStudioModal 実 useStudioShortcuts capture 順序での Escape ラッチ・長押し抑止・スライダー外解放・select/処理中保護", async () => {
    const onClose = vi.fn();
    const studio = makeStudio();
    depthCameraStoreActions.updateCamera({ enabled: true });

    let resolveCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveCopy = res;
        }),
    );
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          { studio },
          createElement(DepthCameraStudioModal, { studio, open: true, onClose }),
        ),
      );
    });

    const modal = must(
      harness.container.querySelector('[data-testid="depth-camera-studio-modal"]'),
      "modal",
    );
    const dialogBody = modal.childNodes[0] as TestElement;

    // Inner click must NOT close or trigger error
    await act(async () => {
      dispatchEvent(dialogBody, "pointerdown", { pointerId: 1, button: 0 });
      dispatchEvent(dialogBody, "pointerup", { pointerId: 1, button: 0 });
    });
    expect(onClose).toHaveBeenCalledTimes(0);
    expect(harness.container.querySelector('[data-testid="depth-tool-feedback"]')).toBeNull();

    // Open share drawer and focus textarea -> 1st Escape blurs + latches; repeat Escape does NOT close; keyup releases!
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="depth-share-drawer-toggle"]'),
          "share toggle",
        ),
        "click",
      );
    });
    const shareArea = must(
      harness.container.querySelector('[data-testid="depth-share-textarea"]'),
      "share area",
    );
    await act(async () => {
      shareArea.focus();
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(harness.document.activeElement).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(0);
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: true });
    });
    expect(onClose).toHaveBeenCalledTimes(0);
    await act(async () => {
      harness.dispatchWindow("keyup", { key: "Escape", code: "Escape" });
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Reopen & verify visibilitychange("hidden") releases latch + select protects Escape
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          { studio },
          createElement(DepthCameraStudioModal, { studio, open: false, onClose }),
        ),
      );
    });
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          { studio },
          createElement(DepthCameraStudioModal, { studio, open: true, onClose }),
        ),
      );
    });
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="depth-modal-tab-focus"]'), "focus tab"),
        "click",
      );
    });
    const selectEl = must(harness.container.querySelector("select"), "focus mode select");
    await act(async () => {
      selectEl.focus();
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Slider drag preemption Escape -> 2nd repeat Escape blocked -> blur releases -> Escape closes!
    const allRanges = harness.container.querySelectorAll('input[type="range"]');
    const rangeInput = must(allRanges[allRanges.length - 1], "dof range");
    await act(async () => {
      selectEl.blur();
      dispatchEvent(rangeInput, "pointerdown", { pointerId: 7, button: 0 });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: true });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      harness.document.dispatchVisibility("hidden");
      harness.document.dispatchVisibility("visible");
    });

    // B4 Case A: Drag -> Escape -> pointerup -> repeat Escape MUST stay latched! Then keyup releases -> Escape closes.
    await act(async () => {
      dispatchEvent(rangeInput, "pointerdown", { pointerId: 11, button: 0 });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    await act(async () => {
      dispatchEvent(rangeInput, "pointerup", { pointerId: 11, button: 0 });
      harness.dispatchWindow("pointerup", { pointerId: 11, button: 0 });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: true });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      harness.dispatchWindow("keyup", { key: "Escape", code: "Escape" });
    });

    // B4 Case B: Drag -> single Escape -> keyup (before pointerup) -> next single Escape MUST close immediately!
    await act(async () => {
      dispatchEvent(rangeInput, "pointerdown", { pointerId: 12, button: 0 });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    await act(async () => {
      harness.dispatchWindow("keyup", { key: "Escape", code: "Escape" });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Reopen & verify outside-input pointerup clears slider drag tracking cleanly
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          { studio },
          createElement(DepthCameraStudioModal, { studio, open: false, onClose }),
        ),
      );
    });
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          { studio },
          createElement(DepthCameraStudioModal, { studio, open: true, onClose }),
        ),
      );
    });
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="depth-modal-tab-focus"]'), "focus tab"),
        "click",
      );
    });
    const reopenedRanges = harness.container.querySelectorAll('input[type="range"]');
    const reopenedRange = must(reopenedRanges[reopenedRanges.length - 1], "reopened dof range");
    await act(async () => {
      dispatchEvent(reopenedRange, "pointerdown", { pointerId: 8, button: 0 });
      harness.dispatchWindow("pointerup", { pointerId: 8, button: 0 });
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(3);

    // Reopen & verify in-flight copy blocks Escape and backdrop close
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          { studio },
          createElement(DepthCameraStudioModal, { studio, open: false, onClose }),
        ),
      );
    });
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          { studio },
          createElement(DepthCameraStudioModal, { studio, open: true, onClose }),
        ),
      );
    });
    if (!harness.container.querySelector('[data-testid="depth-export-md"]')) {
      await act(async () => {
        dispatchEvent(
          must(
            harness.container.querySelector('[data-testid="depth-share-drawer-toggle"]'),
            "share",
          ),
          "click",
        );
      });
    }
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="depth-export-md"]'), "md"),
        "click",
      );
    });
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="depth-share-copy"]'), "copy"),
        "click",
      );
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(
      must(
        harness.container.querySelector('[data-testid="depth-tool-feedback"]'),
        "busy alert",
      ).getAttribute("role"),
    ).toBe("alert");
    await act(async () => {
      resolveCopy();
      await Promise.resolve();
    });
  });

  it("S3: InbetweenEvalStudioModal 時間入力の丸め前拒否・全角正規化・Escape取消誤通知ゼロ・未変更無更新・切替破棄", async () => {
    const projectId = "proj-1171-ib";
    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(InbetweenEvalStudioModal, {
          open: true,
          projectId,
          initialRightTab: "report",
          onClose: vi.fn(),
        }),
      );
    });

    const reviewInput = must(
      harness.container.querySelector('[data-testid="inbetween-timing-review-input"]'),
      "review input",
    );
    const handDrawnInput = must(
      harness.container.querySelector('[data-testid="inbetween-timing-handdrawn-input"]'),
      "handdrawn input",
    );
    const initReview =
      getInbetweenEvalState().byProject[projectId]?.scenes.turnaround.timing.reviewMinutes ?? 6;

    // Unchanged blur triggers no error & no update
    await act(async () => {
      dispatchEvent(reviewInput, "blur", {}, { bubbles: false });
    });
    expect(harness.container.querySelector('[data-testid="inbetween-timing-error"]')).toBeNull();

    // Pre-rounding boundary & invalid inputs rejected cleanly
    for (const bad of [
      "",
      "   ",
      "-0",
      "-1",
      "-0.04",
      "1200.04",
      "12abc",
      "1e4",
      "0x10",
      "NaN",
      "Infinity",
      "3\u0007",
    ]) {
      await act(async () => {
        setInputValue(reviewInput, bad);
      });
      await act(async () => {
        dispatchEvent(reviewInput, "blur", {}, { bubbles: false });
      });
      const err = must(
        harness.container.querySelector('[data-testid="inbetween-timing-error"]'),
        "timing error",
      );
      expect(err.getAttribute("role")).toBe("alert");
      expect(err.getAttribute("aria-live")).toBe("assertive");
      expect(reviewInput.value).toBe(String(initReview));
    }

    // Hand-drawn pre-rounding boundary: 0.96 (< 1) and 1200.04 (> 1200) rejected
    for (const badHd of ["0.96", "1200.04"]) {
      await act(async () => {
        setInputValue(handDrawnInput, badHd);
      });
      await act(async () => {
        dispatchEvent(handDrawnInput, "keydown", { key: "Enter", repeat: false });
      });
      expect(
        must(
          harness.container.querySelector('[data-testid="inbetween-timing-error"]'),
          "hd err",
        ).getAttribute("role"),
      ).toBe("alert");
    }

    // IME & repeat Enter ignored
    await act(async () => {
      setInputValue(reviewInput, "20");
    });
    await act(async () => {
      dispatchEvent(reviewInput, "keydown", { key: "Enter", isComposing: true });
      dispatchEvent(reviewInput, "keydown", { key: "Enter", keyCode: 229 });
      dispatchEvent(reviewInput, "keydown", { key: "Enter", repeat: true });
    });
    expect(
      getInbetweenEvalState().byProject[projectId]?.scenes.turnaround.timing.reviewMinutes ?? 6,
    ).toBe(initReview);

    // Full-width digits normalized and committed
    await act(async () => {
      setInputValue(reviewInput, "１２．５");
    });
    await act(async () => {
      dispatchEvent(reviewInput, "keydown", { key: "Enter", repeat: false });
    });
    expect(
      getInbetweenEvalState().byProject[projectId]?.scenes.turnaround.timing.reviewMinutes,
    ).toBe(12.5);
    expect(harness.container.querySelector('[data-testid="inbetween-timing-error"]')).toBeNull();

    // Escape restores draft and suppresses blur alert/commit
    await act(async () => {
      setInputValue(reviewInput, "999abc");
    });
    await act(async () => {
      dispatchEvent(reviewInput, "keydown", { key: "Escape", repeat: false });
    });
    expect(reviewInput.value).toBe("12.5");
    expect(harness.container.querySelector('[data-testid="inbetween-timing-error"]')).toBeNull();

    // Switching motionKind discards dirty draft
    await act(async () => {
      setInputValue(reviewInput, "bad-draft");
    });
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="inbetween-studio-motion-occlusion"]'),
          "occlusion btn",
        ),
        "click",
      );
    });
    const occInput = must(
      harness.container.querySelector('[data-testid="inbetween-timing-review-input"]'),
      "occ review input",
    );
    expect(occInput.value).not.toBe("bad-draft");
  });

  it("S3: InbetweenEvalStudioModal ファイル MIME/拡張子・容量・FileReader全異常系・0件非汚染・コピー失敗alert・遅延URL・重複keyゼロ", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:ib-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    // Seed duplicate saved report titles to test unique React keys
    harness.localStorage.setItem(
      INBETWEEN_SAVED_REPORTS_STORAGE_KEY,
      JSON.stringify([
        {
          titleJa: "重複案",
          sceneCount: 1,
          adoptedCount: 0,
          rejectedCount: 0,
          editedCount: 0,
          unresolvedCount: 0,
          savedAtIso: "2026-12-23",
        },
        {
          titleJa: "重複案",
          sceneCount: 1,
          adoptedCount: 0,
          rejectedCount: 0,
          editedCount: 0,
          unresolvedCount: 0,
          savedAtIso: "2026-12-23",
        },
      ]),
    );

    const projectId = "proj-1171-file";
    const onClose = vi.fn();
    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          {
            studio: makeStudio({
              project: { id: projectId, name: "IB" } as StudioStateController["project"],
            }),
          },
          createElement(InbetweenEvalStudioModal, {
            open: true,
            projectId,
            initialRightTab: "report",
            onClose,
          }),
        ),
      );
    });

    // Verify SVG duplicate anomalies render with zero key warnings
    const extraContainer = harness.document.createElement("div");
    harness.document.body.appendChild(extraContainer);
    const extraRoot = createRoot(extraContainer as unknown as Element);
    await act(async () => {
      extraRoot.render(
        createElement(InbetweenFrameCanvasSvg, {
          strokes: [],
          labelJa: "重複不整合テスト",
          anomalies: [
            {
              kind: "contour_break",
              severity: "warning",
              metricValue: 1,
              region: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
              messageJa: "a",
              resolved: false,
            },
            {
              kind: "contour_break",
              severity: "warning",
              metricValue: 1,
              region: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
              messageJa: "b",
              resolved: false,
            },
          ],
        }),
      );
    });
    await act(async () => {
      extraRoot.unmount();
    });
    extraContainer.remove();

    const fileInput = must(harness.container.querySelector('input[type="file"]'), "file input");
    const textarea = must(
      harness.container.querySelector('[data-testid="inbetween-import-textarea"]'),
      "import textarea",
    );
    const applyBtn = must(
      harness.container.querySelector('[data-testid="inbetween-import-apply-btn"]'),
      "apply btn",
    );

    await act(async () => {
      setInputValue(textarea, "既存の下書き");
    });

    // Reject wrong extension / wrong MIME / 0-byte / >512KB without overwriting draft
    const badFiles = [
      { name: "bad.txt", type: "application/json", size: 10, text: async () => "{}" },
      { name: "bad.json", type: "text/plain", size: 10, text: async () => "{}" },
      { name: "empty.json", type: "application/json", size: 0, text: async () => "" },
      { name: "big.json", type: "application/json", size: 513 * 1024, text: async () => "{}" },
    ];
    for (const f of badFiles) {
      fileInput.value = "C:\\fakepath\\keep";
      fileInput.files = [f];
      await act(async () => {
        dispatchEvent(fileInput, "change");
        await Promise.resolve();
      });
      expect(fileInput.value).toBe("");
      expect(textarea.value).toBe("既存の下書き");
      expect(
        must(
          harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
          "fb",
        ).getAttribute("role"),
      ).toBe("alert");
    }

    // file.text() reject does NOT retry FileReader and preserves draft
    const frCtorSpy = vi.fn();
    (globalThis as Record<string, unknown>).FileReader = frCtorSpy;
    fileInput.files = [
      { name: "err.json", type: "", size: 12, text: () => Promise.reject(new Error("io")) },
    ];
    await act(async () => {
      dispatchEvent(fileInput, "change");
      await Promise.resolve();
    });
    expect(frCtorSpy).not.toHaveBeenCalled();
    expect(textarea.value).toBe("既存の下書き");
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    // FileReader fallback: non-string result / onerror / onabort / abort on project switch
    let latestReader: {
      onload: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      result: unknown;
      abort: ReturnType<typeof vi.fn>;
      readAsText: ReturnType<typeof vi.fn>;
    } | null = null;
    class MockFileReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      result: unknown = null;
      abort = vi.fn(() => {
        this.onabort?.();
      });
      readAsText = vi.fn();
      constructor() {
        latestReader = this;
      }
    }
    (globalThis as Record<string, unknown>).FileReader = MockFileReader;

    // Non-string result
    fileInput.files = [{ name: "ALT.JSON", type: "", size: 10 }];
    await act(async () => {
      dispatchEvent(fileInput, "change");
      if (latestReader) {
        latestReader.result = new ArrayBuffer(4);
        latestReader.onload?.();
      }
      await Promise.resolve();
    });
    expect(textarea.value).toBe("既存の下書き");
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    // Busy Escape protection during pending FileReader + abort on project switch!
    fileInput.files = [{ name: "pending.json", type: "application/json", size: 50 }];
    await act(async () => {
      dispatchEvent(fileInput, "change");
    });
    const pendingReader = must(
      latestReader as {
        onload: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        result: unknown;
        abort: ReturnType<typeof vi.fn>;
        readAsText: ReturnType<typeof vi.fn>;
      } | null,
      "pending reader",
    );
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          {
            studio: makeStudio({
              project: {
                id: "proj-1171-switched",
                name: "IB2",
              } as StudioStateController["project"],
            }),
          },
          createElement(InbetweenEvalStudioModal, {
            open: true,
            projectId: "proj-1171-switched",
            initialRightTab: "report",
            onClose,
          }),
        ),
      );
    });
    expect(pendingReader.abort).toHaveBeenCalledTimes(1);

    const countSavedReports = () => {
      const list = harness.container.querySelector('[data-testid="inbetween-saved-reports-list"]');
      return list ? list.childNodes.filter((n) => n instanceof TestElement).length : 0;
    };
    // 0-item import (new titleJa but 0 effective frame changes -> must NOT pollute savedReports!)
    const beforeSavedCount = countSavedReports();
    expect(beforeSavedCount).toBe(2);
    const zeroEffectiveJson = JSON.stringify({
      format: INBETWEEN_REPORT_FORMAT,
      version: INBETWEEN_REPORT_VERSION,
      titleJa: "新規だが0件の報告",
      scenes: [
        {
          motionKind: "turnaround",
          timing: { handDrawnMinutes: 20, reviewMinutes: 5, repairMinutes: 0 },
          frames: [],
        },
      ],
    });
    await act(async () => {
      setInputValue(textarea, zeroEffectiveJson);
    });
    await act(async () => {
      dispatchEvent(applyBtn, "click");
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");
    expect(countSavedReports()).toBe(beforeSavedCount);
    expect(textarea.value).toBe(zeroEffectiveJson);

    // rename policy with 0 valid frames -> rejected without polluting savedReports
    const policySelect = must(
      harness.container.querySelector('[data-testid="inbetween-import-policy"]'),
      "policy",
    );
    await act(async () => {
      setInputValue(policySelect, "rename");
    });
    await act(async () => {
      dispatchEvent(applyBtn, "click");
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");
    expect(countSavedReports()).toBe(beforeSavedCount);

    // Copy failure alerts clearly (no silent swallow)
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("no-clipboard")) },
    });
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="inbetween-copy-report-btn"]'),
          "copy btn",
        ),
        "click",
      );
      await Promise.resolve();
    });
    const copyFb = must(
      harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
      "copy fb",
    );
    expect(copyFb.getAttribute("role")).toBe("alert");
    expect(copyFb.getAttribute("aria-live")).toBe("assertive");

    // Download delayed revoke & unmount cleanup
    await act(async () => {
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="inbetween-download-report-btn"]'),
          "dl btn",
        ),
        "click",
      );
    });
    expect(createdUrls).toHaveLength(1);
    expect(revokedUrls).toHaveLength(0);
    await act(async () => {
      root?.unmount();
      root = null;
    });
    expect(revokedUrls).toEqual(createdUrls);
  });

  it("S3 (Neon B1-B6 徹底検証): スライダー継続・履歴保持・実 ShortcutHost 経路 Escape・overwrite 0件非汚染・FileReader 異常系・別タブ処理中通知", async () => {
    const projectId = "proj-1171-neon";
    const onClose = vi.fn();
    harness.localStorage.setItem(
      INBETWEEN_SAVED_REPORTS_STORAGE_KEY,
      JSON.stringify([
        {
          titleJa: "既存比較案",
          sceneCount: 1,
          adoptedCount: 1,
          rejectedCount: 0,
          editedCount: 0,
          unresolvedCount: 0,
          savedAtIso: "2026-12-23",
        },
      ]),
    );
    root = createRoot(harness.container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(
          ShortcutHost,
          {
            studio: makeStudio({
              project: { id: projectId, name: "IB" } as StudioStateController["project"],
            }),
          },
          createElement(InbetweenEvalStudioModal, {
            open: true,
            projectId,
            initialRightTab: "frame",
            onClose,
          }),
        ),
      );
    });

    const modal = must(
      harness.container.querySelector('[data-testid="inbetween-eval-studio-modal"]'),
      "ib modal",
    );
    const dialogBody = modal.childNodes[0] as TestElement;

    // Inner click must NOT close or trigger error
    await act(async () => {
      dispatchEvent(dialogBody, "pointerdown", { pointerId: 1, button: 0 });
      dispatchEvent(dialogBody, "pointerup", { pointerId: 1, button: 0 });
    });
    expect(onClose).toHaveBeenCalledTimes(0);

    // B1: Slider drag stays active across pointerdown -> change -> pointerup and commits value!
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="inbetween-mode-split"]'), "split btn"),
        "click",
      );
    });
    const splitSlider = must(
      harness.container.querySelector('[data-testid="inbetween-split-slider"]'),
      "split slider",
    );
    await act(async () => {
      dispatchEvent(splitSlider, "pointerdown", { pointerId: 2, button: 0 });
    });
    await act(async () => {
      setInputValue(splitSlider, "70");
    });
    await act(async () => {
      dispatchEvent(splitSlider, "pointerup", { pointerId: 2, button: 0 });
    });
    expect(getInbetweenEvalState().byProject[projectId]?.splitPercent).toBe(70);

    // B4 Case A: Drag -> Escape -> pointerup -> repeat Escape stays latched -> keyup -> Escape closes
    await act(async () => {
      dispatchEvent(splitSlider, "pointerdown", { pointerId: 3, button: 0 });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    await act(async () => {
      dispatchEvent(splitSlider, "pointerup", { pointerId: 3, button: 0 });
      harness.dispatchWindow("pointerup", { pointerId: 3, button: 0 });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: true });
    });
    expect(onClose).toHaveBeenCalledTimes(0);
    await act(async () => {
      harness.dispatchWindow("keyup", { key: "Escape", code: "Escape" });
    });

    // B4 Case B: Drag -> single Escape -> keyup (before pointerup) -> next single Escape closes!
    await act(async () => {
      dispatchEvent(splitSlider, "pointerdown", { pointerId: 4, button: 0 });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    await act(async () => {
      harness.dispatchWindow("keyup", { key: "Escape", code: "Escape" });
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // B2: Adopt frame + activate filter -> switch to report -> edit timing -> Undo/filter MUST survive!
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="inbetween-adopt-frame-btn"]'), "adopt"),
        "click",
      );
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="inbetween-filter-adopted"]'), "filter"),
        "click",
      );
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="inbetween-studio-tab-report"]'),
          "report tab",
        ),
        "click",
      );
    });
    const undoBtn = must(
      harness.container.querySelector('[data-testid="inbetween-undo-btn"]'),
      "undo",
    );
    expect(undoBtn.disabled).toBe(false);
    const reviewInput = must(
      harness.container.querySelector('[data-testid="inbetween-timing-review-input"]'),
      "review input",
    );
    await act(async () => {
      setInputValue(reviewInput, "15");
    });
    await act(async () => {
      dispatchEvent(reviewInput, "blur", {}, { bubbles: false });
    });
    expect(
      getInbetweenEvalState().byProject[projectId]?.scenes.turnaround.timing.reviewMinutes,
    ).toBe(15);
    expect(undoBtn.disabled).toBe(false);
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-filter-adopted"]'),
        "adopted filter",
      ).getAttribute("aria-pressed"),
    ).toBe("true");

    // B3 + NB1: Real ShortcutHost Escape on timing input (BOTH invalid and valid drafts!)
    // ZERO false role="alert", ZERO store commit, draft reverted, repeat Escape blocked, keyup releases!
    for (const draft of ["999abc", "25"]) {
      await act(async () => {
        reviewInput.focus();
        setInputValue(reviewInput, draft);
      });
      await act(async () => {
        harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
      });
      expect(reviewInput.value).toBe("15");
      expect(
        getInbetweenEvalState().byProject[projectId]?.scenes.turnaround.timing.reviewMinutes,
      ).toBe(15);
      expect(harness.container.querySelector('[data-testid="inbetween-timing-error"]')).toBeNull();
      expect(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
      ).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      await act(async () => {
        harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: true });
      });
      expect(onClose).toHaveBeenCalledTimes(1);
      await act(async () => {
        harness.dispatchWindow("keyup", { key: "Escape", code: "Escape" });
      });
    }

    // <select> focus protects Escape
    const policySelect = must(
      harness.container.querySelector('[data-testid="inbetween-import-policy"]'),
      "policy",
    );
    await act(async () => {
      policySelect.focus();
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    policySelect.blur();

    // B5: overwrite policy with frames: [] and unchanged/omitted timing MUST reject and NOT pollute savedReports
    const textarea = must(
      harness.container.querySelector('[data-testid="inbetween-import-textarea"]'),
      "import textarea",
    );
    const applyBtn = must(
      harness.container.querySelector('[data-testid="inbetween-import-apply-btn"]'),
      "apply btn",
    );
    const countReports = () => {
      const list = harness.container.querySelector('[data-testid="inbetween-saved-reports-list"]');
      return list ? list.childNodes.filter((n) => n instanceof TestElement).length : 0;
    };
    const beforeOverwriteCount = countReports();
    expect(beforeOverwriteCount).toBe(1);
    const overwriteNoopJson = JSON.stringify(
      {
        format: INBETWEEN_REPORT_FORMAT,
        version: INBETWEEN_REPORT_VERSION,
        titleJa: "上書き0件テスト",
        scenes: [
          {
            motionKind: "turnaround",
            timing: { handDrawnMinutes: 27, reviewMinutes: 15, repairMinutes: 0 },
            frames: [],
          },
        ],
      },
      null,
      "\t",
    );
    await act(async () => {
      setInputValue(policySelect, "overwrite");
      setInputValue(textarea, overwriteNoopJson);
    });
    await act(async () => {
      dispatchEvent(applyBtn, "click");
    });
    expect(countReports()).toBe(beforeOverwriteCount);
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    // Pretty-printed valid JSON with actual change -> status (NO false control char warning!)
    const prettyValidImport = JSON.stringify(
      {
        format: INBETWEEN_REPORT_FORMAT,
        version: INBETWEEN_REPORT_VERSION,
        titleJa: "整形正規取込",
        scenes: [
          {
            motionKind: "turnaround",
            timing: { handDrawnMinutes: 30, reviewMinutes: 10, repairMinutes: 2 },
            frames: [],
          },
        ],
      },
      null,
      "\t",
    ).replace(/\n/g, "\r\n");
    await act(async () => {
      setInputValue(textarea, prettyValidImport);
    });
    await act(async () => {
      dispatchEvent(applyBtn, "click");
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("status");
    expect(
      getInbetweenEvalState().byProject[projectId]?.scenes.turnaround.timing.reviewMinutes,
    ).toBe(10);

    // Decoded control char in JSON -> alert & draft preserved
    const badCtrlJson = `{"format":"${INBETWEEN_REPORT_FORMAT}","version":1,"titleJa":"bad\\u0007","scenes":[]}`;
    await act(async () => {
      setInputValue(textarea, badCtrlJson);
    });
    await act(async () => {
      dispatchEvent(applyBtn, "click");
    });
    expect(textarea.value).toBe(badCtrlJson);
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    // Clipboard undefined -> alert
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="inbetween-copy-report-btn"]'), "copy"),
        "click",
      );
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    // FileReader missing / onerror / onabort
    Reflect.deleteProperty(globalThis as Record<string, unknown>, "FileReader");
    const fileInput = must(harness.container.querySelector('input[type="file"]'), "file input");
    fileInput.files = [{ name: "no-fr.json", type: "application/json", size: 10 }];
    await act(async () => {
      dispatchEvent(fileInput, "change");
      await Promise.resolve();
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    class ErrorReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      result: unknown = null;
      abort = vi.fn();
      readAsText() {
        this.onerror?.();
      }
    }
    (globalThis as Record<string, unknown>).FileReader = ErrorReader;
    fileInput.files = [{ name: "err-fr.json", type: "application/json", size: 10 }];
    await act(async () => {
      dispatchEvent(fileInput, "change");
      await Promise.resolve();
    });
    expect(
      must(
        harness.container.querySelector('[data-testid="inbetween-share-feedback"]'),
        "fb",
      ).getAttribute("role"),
    ).toBe("alert");

    // NB2: Pending copy while switched to frame tab -> Escape & close button show visible inbetween-busy-notice!
    let resolveCopy!: () => void;
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(
          () =>
            new Promise<void>((res) => {
              resolveCopy = res;
            }),
        ),
      },
    });
    await act(async () => {
      dispatchEvent(
        must(harness.container.querySelector('[data-testid="inbetween-copy-report-btn"]'), "copy"),
        "click",
      );
      dispatchEvent(
        must(
          harness.container.querySelector('[data-testid="inbetween-studio-tab-frame"]'),
          "frame tab",
        ),
        "click",
      );
    });
    await act(async () => {
      harness.dispatchWindow("keydown", { key: "Escape", code: "Escape", repeat: false });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    const busyBanner = must(
      harness.container.querySelector('[data-testid="inbetween-busy-notice"]'),
      "busy notice",
    );
    expect(busyBanner.getAttribute("role")).toBe("alert");
    expect(busyBanner.getAttribute("aria-live")).toBe("assertive");
    await act(async () => {
      resolveCopy();
      await Promise.resolve();
    });
    expect(harness.container.querySelector('[data-testid="inbetween-busy-notice"]')).toBeNull();
  });
});
