import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  applyFlashbackStoryTimelineDemo,
  applyStoryConsistencyBenchmarkDemo,
  bibleVersionActions,
  getBibleVersionState,
  getShotCastingState,
  getStoryConsistencyState,
  getStoryTimelineState,
  getWorldBibleState,
  isEntryVisibleInContext,
  StoryConsistencyPanel,
  StoryTimelinePanel,
  shotCastingActions,
  storyConsistencyActions,
  storyTimelineActions,
  type WorldBibleContext,
  worldBibleActions,
} from "../features/bible";
import { CONSISTENCY_PACK_FORMAT } from "../features/bible/storyConsistencyExport";
import { LICENSED_CONSISTENCY_SAMPLE_TITLE } from "../features/bible/storyConsistencyPresets";
import { STORY_TIMELINE_PACK_FORMAT } from "../features/bible/storyTimelineExport";

const REPO_ROOT = process.cwd();
const CONSISTENCY_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/StoryConsistencyPanel.tsx");
const TIMELINE_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/StoryTimelinePanel.tsx");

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
  href = "";
  download = "";
  isContentEditable = false;
  onAnchorClick?: () => void;

  constructor(tag: string, doc: TestDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase(), doc);
    this.tagName = ns === "http://www.w3.org/2000/svg" ? tag : tag.toUpperCase();
    this.namespaceURI = ns;
  }
  setAttribute(name: string, val: string) {
    const k = name.toLowerCase();
    const s = String(val);
    this.attributes.set(k, s);
    if (k === "id") this.id = s;
    if (k === "class") this.className = s;
    if (k === "type") this.type = s;
    if (k === "value") this.value = s;
    if (k === "tabindex") this.tabIndex = Number(s);
    if (k === "disabled") this.disabled = true;
    if (k === "checked") this.checked = true;
  }
  setAttributeNS(_ns: string | null, name: string, val: string) {
    this.setAttribute(name, val);
  }
  getAttribute(name: string): string | null {
    const k = name.toLowerCase();
    if (this.attributes.has(k)) return this.attributes.get(k) ?? null;
    if (k === "type" && this.type) return this.type;
    if (k === "id" && this.id) return this.id;
    return null;
  }
  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }
  removeAttribute(name: string) {
    const k = name.toLowerCase();
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
    if (k === "checked") this.checked = false;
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
  get children(): TestElement[] {
    return this.childNodes.filter((c): c is TestElement => c instanceof TestElement);
  }
  get options(): TestElement[] {
    return this.querySelectorAll("option");
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    fireReactProp(this, "onFocus", { currentTarget: this, target: this });
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    fireReactProp(this, "onBlur", { currentTarget: this, target: this });
  }
  click() {
    if (this.disabled) return;
    if (this.tagName === "A" && this.onAnchorClick) {
      this.onAnchorClick();
      return;
    }
    fireReactProp(this, "onClick", { button: 0, currentTarget: this, target: this });
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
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
  getElementById(id: string) {
    return this.querySelector(`#${id}`);
  }
  querySelectorAll(selector: string) {
    return this.documentElement.querySelectorAll(selector);
  }
  querySelector(selector: string) {
    return this.documentElement.querySelector(selector);
  }
}

function getReactProps(el: TestElement): Record<string, unknown> | null {
  const rec = el as unknown as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (key.startsWith("__reactProps$")) {
      return rec[key] as Record<string, unknown>;
    }
  }
  return null;
}

function fireReactProp(el: TestElement, propName: string, ev: Record<string, unknown>) {
  const props = getReactProps(el);
  const fn = props?.[propName];
  if (typeof fn === "function") {
    fn({
      target: el,
      currentTarget: el,
      preventDefault() {},
      stopPropagation() {},
      nativeEvent: { isComposing: false, keyCode: 0, stopImmediatePropagation() {} },
      ...ev,
    });
  }
}

function mustQuery(container: TestElement, selector: string): TestElement {
  const found = container.querySelector(selector);
  if (!found) {
    throw new Error(`Expected element matching "${selector}"`);
  }
  return found;
}

function typeValue(el: TestElement, value: string) {
  el.value = value;
  fireReactProp(el, "onChange", { target: el, currentTarget: el });
}

function pressKey(
  el: TestElement,
  key: string,
  options?: { isComposing?: boolean; keyCode?: number; repeat?: boolean },
): { stoppedImmediate: boolean; stoppedProp: boolean; prevented: boolean } {
  let stoppedImmediate = false;
  let stoppedProp = false;
  let prevented = false;
  const nativeEvent = {
    isComposing: Boolean(options?.isComposing),
    keyCode: options?.keyCode ?? 0,
    stopImmediatePropagation() {
      stoppedImmediate = true;
    },
  };
  fireReactProp(el, "onKeyDown", {
    key,
    isComposing: Boolean(options?.isComposing),
    keyCode: options?.keyCode ?? 0,
    repeat: Boolean(options?.repeat),
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stoppedProp = true;
    },
    nativeEvent,
  });
  return { stoppedImmediate, stoppedProp, prevented };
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
      map.set(key, String(value));
    },
  };
}

class MockWindow {
  private listeners = new Map<string, ListenerEntry[]>();
  document: TestDocument;
  Element = TestElement;
  HTMLElement = TestElement;
  HTMLIFrameElement = class HTMLIFrameElement extends TestElement {};
  Node = TestNode;
  setTimeout = globalThis.setTimeout.bind(globalThis);
  clearTimeout = globalThis.clearTimeout.bind(globalThis);
  constructor(doc: TestDocument) {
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
  dispatchKeyDown(ev: {
    key: string;
    code?: string;
    repeat?: boolean;
    isComposing?: boolean;
    keyCode?: number;
    target?: EventTarget | null;
  }) {
    let stoppedImmediate = false;
    const eventObj = {
      key: ev.key,
      code: ev.code ?? ev.key,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: Boolean(ev.repeat),
      isComposing: Boolean(ev.isComposing),
      keyCode: ev.keyCode ?? 0,
      target: ev.target ?? this.document.activeElement ?? null,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {
        stoppedImmediate = true;
      },
    };
    const list = [...(this.listeners.get("keydown") ?? [])];
    for (const item of list) {
      if (item.capture) {
        item.fn(eventObj);
        if (stoppedImmediate) return;
      }
    }
    for (const item of list) {
      if (!item.capture) {
        item.fn(eventObj);
        if (stoppedImmediate) return;
      }
    }
  }
  dispatchKeyUp(ev: { key: string; code?: string; target?: EventTarget | null }) {
    const eventObj = {
      key: ev.key,
      code: ev.code ?? ev.key,
      target: ev.target ?? this.document.activeElement ?? null,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    const list = [...(this.listeners.get("keyup") ?? [])];
    for (const item of list) {
      if (item.capture) item.fn(eventObj);
    }
    for (const item of list) {
      if (!item.capture) item.fn(eventObj);
    }
  }
  dispatchBlur() {
    const list = [...(this.listeners.get("blur") ?? [])];
    for (const item of list) {
      item.fn({ type: "blur" });
    }
  }
}

const CONTEXT_A: WorldBibleContext = {
  projectId: "proj_qa_1036_a",
  projectTitle: "第1話 潮待ち",
  seriesId: "series_qa_1036_a",
  seriesTitle: "検証A",
  sharedScopeId: "scope_qa_1036_a",
  episodeId: "ep_01",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

const CONTEXT_B: WorldBibleContext = {
  projectId: "proj_qa_1036_b",
  projectTitle: "別作品 B",
  seriesId: "series_qa_1036_b",
  seriesTitle: "検証B",
  sharedScopeId: "scope_qa_1036_b",
  episodeId: "ep_01",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

interface HarnessEnv {
  doc: TestDocument;
  win: MockWindow;
  container: TestElement;
  root: Root;
  mountedRoots: Root[];
}

function createHarnessEnv(): HarnessEnv {
  const doc = new TestDocument();
  const win = new MockWindow(doc);
  doc.defaultView = win as unknown as Record<string, unknown>;
  doc.activeElement = doc.body;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("HTMLIFrameElement", class HTMLIFrameElement extends TestElement {});
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", createMemoryStorage());
  const root = createRoot(container as unknown as Element);
  return { doc, win, container, root, mountedRoots: [root] };
}

function teardownEnv(env: HarnessEnv) {
  act(() => {
    for (const r of env.mountedRoots) {
      r.unmount();
    }
  });
  storyConsistencyActions.resetAllForTests();
  storyTimelineActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

function renderConsistency(env: HarnessEnv, context: WorldBibleContext = CONTEXT_A) {
  const visibleEntries = getWorldBibleState().entries.filter((e) =>
    isEntryVisibleInContext(e, context),
  );
  act(() => {
    env.root.render(
      createElement(StoryConsistencyPanel, {
        context,
        visibleEntries,
        castingDocument: getShotCastingState().document,
        versionDocument: getBibleVersionState().document,
        timelineDocument: getStoryTimelineState().document,
        timeline: null,
        onJumpToArticle: () => {},
        onJumpToCastingCut: () => {},
        onJumpToVersion: () => {},
        onJumpToTimelineEvent: () => {},
      }),
    );
  });
}

function renderTimeline(
  env: HarnessEnv,
  context: WorldBibleContext = CONTEXT_A,
  opts?: { emptyEntries?: boolean },
) {
  const visibleEntries = opts?.emptyEntries
    ? []
    : getWorldBibleState().entries.filter((e) => isEntryVisibleInContext(e, context));
  act(() => {
    env.root.render(
      createElement(StoryTimelinePanel, {
        context,
        visibleEntries,
        castingDocument: getShotCastingState().document,
        versionDocument: getBibleVersionState().document,
        timeline: null,
        onJumpToArticle: () => {},
        onJumpToCastingCut: () => {},
        onJumpToVersions: () => {},
      }),
    );
  });
}

function seedConsistencyDemo(context: WorldBibleContext = CONTEXT_A) {
  act(() => {
    applyStoryConsistencyBenchmarkDemo(context);
    storyConsistencyActions.syncContext(context);
  });
}

function seedTimelineDemo(context: WorldBibleContext = CONTEXT_A) {
  act(() => {
    applyFlashbackStoryTimelineDemo(context);
    storyTimelineActions.syncContext(context);
  });
}

const FAKE_STUDIO_CONTROLLER = {
  exportModalOpen: false,
  workspace: "photo",
  activeStudioMode: "bible",
} as unknown as StudioStateController;

function installPriorityShortcutCaptureListener(env: HarnessEnv): () => void {
  const listener = (ev: unknown) => {
    handleStudioPriorityShortcutKeyDown(
      ev as Parameters<typeof handleStudioPriorityShortcutKeyDown>[0],
      FAKE_STUDIO_CONTROLLER,
      { activeStudioMode: "bible" },
    );
  };
  env.win.addEventListener("keydown", listener, true);
  return () => env.win.removeEventListener("keydown", listener, true);
}

function dispatchEscapeWithRealShortcuts(
  env: HarnessEnv,
  opts?: {
    repeat?: boolean;
    isComposing?: boolean;
    keyCode?: number;
    target?: TestElement | null;
  },
) {
  act(() => {
    env.win.dispatchKeyDown({
      key: "Escape",
      code: "Escape",
      repeat: opts?.repeat,
      isComposing: opts?.isComposing,
      keyCode: opts?.keyCode,
      target: (opts?.target ?? env.doc.activeElement) as unknown as EventTarget | null,
    });
  });
}

function releaseEscapeKey(env: HarnessEnv) {
  act(() => {
    env.win.dispatchKeyUp({ key: "Escape", code: "Escape" });
  });
}

describe("Issue #1036: StoryConsistencyPanel & StoryTimelinePanel 実DOM QA 検証", () => {
  let env: HarnessEnv;

  beforeEach(() => {
    env = createHarnessEnv();
    for (let i = 0; i < 20 && hasActiveModalEscapeHandler(); i += 1) {
      invokeTopModalEscapeHandler();
    }
  });

  afterEach(() => {
    act(() => {
      for (let i = 0; i < 20 && hasActiveModalEscapeHandler(); i += 1) {
        invokeTopModalEscapeHandler();
      }
    });
    teardownEnv(env);
  });

  it("シナリオ 1: 比較評価 8 数値欄の全角正規化・不正入力復元・名称検証・IME/長押し・二重確定防止・alert/status 排他", () => {
    seedConsistencyDemo(CONTEXT_A);
    act(() => {
      storyConsistencyActions.setActiveSubView("evaluation");
    });
    renderConsistency(env, CONTEXT_A);

    const countIds = [
      "consistency-eval-manual-missed",
      "consistency-eval-manual-fp",
      "consistency-eval-assisted-missed",
      "consistency-eval-assisted-fp",
    ];
    const minIds = [
      "consistency-eval-manual-review",
      "consistency-eval-manual-fix",
      "consistency-eval-assisted-review",
      "consistency-eval-assisted-fix",
    ];

    for (const id of countIds) {
      const el = mustQuery(env.container, `#${id}`);
      expect(el.getAttribute("type")).toBe("text");
      expect(el.getAttribute("inputmode")).toBe("numeric");
      expect(env.container.querySelector(`label[for="${id}"]`)).not.toBeNull();
    }
    for (const id of minIds) {
      const el = mustQuery(env.container, `#${id}`);
      expect(el.getAttribute("type")).toBe("text");
      expect(el.getAttribute("inputmode")).toBe("decimal");
      expect(env.container.querySelector(`label[for="${id}"]`)).not.toBeNull();
    }

    const manualMissed = mustQuery(env.container, "#consistency-eval-manual-missed");
    const manualReview = mustQuery(env.container, "#consistency-eval-manual-review");
    const sampleTitle = mustQuery(env.container, "#consistency-eval-sample-title");
    const beforeCount = getStoryConsistencyState().document.comparisonRecords.length;

    // Full-width valid input normalizes and commits
    act(() => {
      typeValue(manualMissed, "３");
      manualMissed.blur();
    });
    expect(manualMissed.value).toBe("3");

    act(() => {
      typeValue(manualReview, "１２．５");
      manualReview.blur();
    });
    expect(manualReview.value).toBe("12.5");

    // Enter commits once and skips duplicate blur commit
    act(() => {
      typeValue(manualMissed, "4");
      pressKey(manualMissed, "Enter");
      manualMissed.blur();
    });
    expect(manualMissed.value).toBe("4");

    // IME composing Enter & repeat Enter do not commit or blur
    act(() => {
      typeValue(manualMissed, "99");
      pressKey(manualMissed, "Enter", { isComposing: true });
      pressKey(manualMissed, "Enter", { keyCode: 229 });
      pressKey(manualMissed, "Enter", { repeat: true });
    });
    expect(manualMissed.value).toBe("99");

    // Escape restores committed value ("4") and skips blur commit
    act(() => {
      pressKey(manualMissed, "Escape");
      manualMissed.blur();
    });
    expect(manualMissed.value).toBe("4");

    // Invalid inputs restore previous value + role="alert" + aria-invalid
    const invalidCountCases = [
      "ー",
      "1e3",
      "0xff",
      "12分",
      "+5",
      "1,000",
      "Infinity",
      "NaN",
      "-1",
      "100000",
      "1.5",
      "   ",
      "1\u0007",
    ];
    for (const bad of invalidCountCases) {
      act(() => {
        typeValue(manualMissed, bad);
        manualMissed.blur();
      });
      expect(manualMissed.value).toBe("4");
      expect(manualMissed.getAttribute("aria-invalid")).toBe("true");
      expect(manualMissed.getAttribute("aria-describedby")).toBe("consistency-eval-error");
      const err = mustQuery(env.container, '[data-testid="consistency-eval-error"]');
      expect(err.getAttribute("role")).toBe("alert");
      expect(env.container.querySelector('[role="status"]')).toBeNull();
    }

    // Decimal >1 decimal digit rejected on minutes field
    act(() => {
      typeValue(manualReview, "12.56");
      manualReview.blur();
    });
    expect(manualReview.value).toBe("12.5");
    expect(
      mustQuery(env.container, '[data-testid="consistency-eval-error"]').getAttribute("role"),
    ).toBe("alert");
    expect(getStoryConsistencyState().document.comparisonRecords.length).toBe(beforeCount);

    // Empty sample title must NOT silently fall back to default title
    act(() => {
      typeValue(sampleTitle, "   ");
    });
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-record-eval-btn"]').click();
    });
    expect(
      mustQuery(env.container, '[data-testid="consistency-eval-error"]').getAttribute("role"),
    ).toBe("alert");
    expect(getStoryConsistencyState().document.comparisonRecords.length).toBe(beforeCount);

    // Restricted license refuses and keeps drafts
    const licenseSelect = mustQuery(
      env.container,
      '[data-testid="consistency-eval-license-select"]',
    );
    const memoInput = mustQuery(env.container, "#consistency-eval-memo");
    act(() => {
      typeValue(sampleTitle, LICENSED_CONSISTENCY_SAMPLE_TITLE);
      typeValue(memoInput, "下書きメモ保持テスト");
      typeValue(licenseSelect, "restricted");
    });
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-record-eval-btn"]').click();
    });
    expect(
      mustQuery(env.container, '[data-testid="consistency-eval-error"]').getAttribute("role"),
    ).toBe("alert");
    expect(memoInput.value).toBe("下書きメモ保持テスト");

    // Control char in memo rejected
    act(() => {
      typeValue(licenseSelect, "licensed");
      typeValue(memoInput, "NG\u0007メモ");
    });
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-record-eval-btn"]').click();
    });
    expect(
      mustQuery(env.container, '[data-testid="consistency-eval-error"]').getAttribute("role"),
    ).toBe("alert");

    // Valid record clears evalFormError and shows role="status" exclusively
    act(() => {
      typeValue(memoInput, "正常記録テスト");
    });
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-record-eval-btn"]').click();
    });
    expect(getStoryConsistencyState().document.comparisonRecords.length).toBe(beforeCount + 1);
    expect(env.container.querySelector('[data-testid="consistency-eval-error"]')).toBeNull();
    expect(
      mustQuery(env.container, '[data-testid="consistency-feedback-banner"]').getAttribute("role"),
    ).toBe("status");
    expect(env.container.querySelector('[role="alert"]')).toBeNull();

    // Switching from eval numeric error to action feedback clears evalInvalidField (no orphaned aria-invalid)
    act(() => {
      typeValue(manualMissed, "bad");
      manualMissed.blur();
    });
    expect(manualMissed.getAttribute("aria-invalid")).toBe("true");
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-recheck-btn"]').click();
    });
    expect(env.container.querySelector('[data-testid="consistency-eval-error"]')).toBeNull();
    expect(manualMissed.getAttribute("aria-invalid")).toBeNull();
    expect(manualMissed.getAttribute("aria-describedby")).toBeNull();
  });

  it("シナリオ 2: useStudioShortcuts 先行 capture 下での検索欄 Escape 優先・repeat ラッチ・select repeat 後回復・空状態 LIFO・window blur 非消去", () => {
    const removePriority = installPriorityShortcutCaptureListener(env);
    try {
      seedConsistencyDemo(CONTEXT_A);
      renderConsistency(env, CONTEXT_A);

      // Open exchange drawer, type search text, verify window blur keeps drafts
      act(() => {
        mustQuery(env.container, '[data-testid="consistency-exchange-toggle-btn"]').click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      const searchInput = mustQuery(env.container, '[data-testid="consistency-search-input"]');
      const importInput = mustQuery(env.container, '[data-testid="consistency-import-input"]');
      act(() => {
        typeValue(searchInput, "アオイ");
        typeValue(importInput, '{"draft":true}');
        env.win.dispatchBlur();
      });
      expect(searchInput.value).toBe("アオイ");
      expect(importInput.value).toBe('{"draft":true}');

      // Focus search input while drawer is open: 1st Escape clears search (drawer stays open), repeat does NOT close drawer
      act(() => {
        searchInput.focus();
      });
      dispatchEscapeWithRealShortcuts(env, { repeat: false, target: searchInput });
      expect(searchInput.value).toBe("");
      expect(
        env.container.querySelector('[data-testid="consistency-exchange-drawer"]'),
      ).not.toBeNull();
      dispatchEscapeWithRealShortcuts(env, { repeat: true, target: searchInput });
      expect(
        env.container.querySelector('[data-testid="consistency-exchange-drawer"]'),
      ).not.toBeNull();
      releaseEscapeKey(env);

      // Select target repeat Escape + keyup must NOT swallow next single Escape
      const dispSelect = mustQuery(env.container, '[data-testid="consistency-disposition-filter"]');
      dispatchEscapeWithRealShortcuts(env, { repeat: true, target: dispSelect });
      releaseEscapeKey(env);

      // IME Escape does NOT close drawer
      dispatchEscapeWithRealShortcuts(env, { isComposing: true });
      dispatchEscapeWithRealShortcuts(env, { keyCode: 229 });
      expect(
        env.container.querySelector('[data-testid="consistency-exchange-drawer"]'),
      ).not.toBeNull();

      // Next single Escape closes drawer -> zero active handlers
      dispatchEscapeWithRealShortcuts(env, { target: env.doc.body });
      releaseEscapeKey(env);
      expect(env.container.querySelector('[data-testid="consistency-exchange-drawer"]')).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Hidden add-draft form on subtab switch unregisters Escape handler
      act(() => {
        storyConsistencyActions.setActiveSubView("cuts");
      });
      renderConsistency(env, CONTEXT_A);
      act(() => {
        mustQuery(env.container, '[data-testid="consistency-add-draft-toggle-btn"]').click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        storyConsistencyActions.setActiveSubView("findings");
      });
      renderConsistency(env, CONTEXT_A);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // StoryTimelinePanel empty state -> open addEventForm -> open exchangeDrawer -> LIFO closes drawer first!
      storyTimelineActions.resetAllForTests();
      renderTimeline(env, CONTEXT_B);
      act(() => {
        mustQuery(env.container, '[data-testid="story-timeline-start-add-event-btn"]').click();
      });
      act(() => {
        mustQuery(env.container, '[data-testid="story-timeline-exchange-toggle-btn"]').click();
      });
      expect(
        env.container.querySelector('[data-testid="story-timeline-add-event-form"]'),
      ).not.toBeNull();
      expect(
        env.container.querySelector('[data-testid="story-timeline-exchange-drawer"]'),
      ).not.toBeNull();
      dispatchEscapeWithRealShortcuts(env, { target: env.doc.body });
      releaseEscapeKey(env);
      expect(
        env.container.querySelector('[data-testid="story-timeline-exchange-drawer"]'),
      ).toBeNull();
      expect(
        env.container.querySelector('[data-testid="story-timeline-add-event-form"]'),
      ).not.toBeNull();
      dispatchEscapeWithRealShortcuts(env, { target: env.doc.body });
      releaseEscapeKey(env);
      expect(
        env.container.querySelector('[data-testid="story-timeline-add-event-form"]'),
      ).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // StoryTimelinePanel LIFO with populated data: addEventForm + exchangeDrawer + reorderPreview + key hold latch
      seedTimelineDemo(CONTEXT_A);
      renderTimeline(env, CONTEXT_A);
      act(() => {
        mustQuery(env.container, '[data-testid="story-timeline-add-event-toggle-btn"]').click();
      });
      act(() => {
        mustQuery(env.container, '[data-testid="story-timeline-exchange-toggle-btn"]').click();
      });
      const tlSearch = mustQuery(env.container, '[data-testid="story-timeline-search-input"]');
      const tlNewTitle = mustQuery(env.container, '[data-testid="story-timeline-new-event-title"]');
      const tlImport = mustQuery(env.container, '[data-testid="story-timeline-import-input"]');
      act(() => {
        typeValue(tlSearch, "アオイ");
        typeValue(tlNewTitle, "保持下書き出来事");
        typeValue(tlImport, '{"keep":1}');
        env.win.dispatchBlur();
      });
      expect(tlSearch.value).toBe("アオイ");
      expect(tlNewTitle.value).toBe("保持下書き出来事");
      expect(tlImport.value).toBe('{"keep":1}');

      // Search input Escape clears query first (keeps overlays open)
      act(() => {
        tlSearch.focus();
      });
      dispatchEscapeWithRealShortcuts(env, { target: tlSearch });
      expect(tlSearch.value).toBe("");
      expect(
        env.container.querySelector('[data-testid="story-timeline-exchange-drawer"]'),
      ).not.toBeNull();
      releaseEscapeKey(env);

      // Reorder preview (move down event #0) pushes topmost Escape handler
      act(() => {
        mustQuery(env.container, '[data-testid="story-timeline-move-down-0"]').click();
      });
      expect(
        env.container.querySelector('[data-testid="story-timeline-reorder-preview"]'),
      ).not.toBeNull();

      // Holding Escape (repeat:false followed by repeat:true) closes ONLY reorder preview
      dispatchEscapeWithRealShortcuts(env, { repeat: false, target: env.doc.body });
      dispatchEscapeWithRealShortcuts(env, { repeat: true, target: env.doc.body });
      expect(
        env.container.querySelector('[data-testid="story-timeline-reorder-preview"]'),
      ).toBeNull();
      expect(
        env.container.querySelector('[data-testid="story-timeline-exchange-drawer"]'),
      ).not.toBeNull();
      expect(
        env.container.querySelector('[data-testid="story-timeline-add-event-form"]'),
      ).not.toBeNull();
      releaseEscapeKey(env);

      // LIFO 2: closes exchange drawer
      dispatchEscapeWithRealShortcuts(env, { target: env.doc.body });
      releaseEscapeKey(env);
      expect(
        env.container.querySelector('[data-testid="story-timeline-exchange-drawer"]'),
      ).toBeNull();
      expect(
        env.container.querySelector('[data-testid="story-timeline-add-event-form"]'),
      ).not.toBeNull();

      // LIFO 3: closes add event form -> zero active handlers
      dispatchEscapeWithRealShortcuts(env, { target: env.doc.body });
      releaseEscapeKey(env);
      expect(
        env.container.querySelector('[data-testid="story-timeline-add-event-form"]'),
      ).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Switching inspectorTab away unregisters addFactForm Escape handler
      act(() => {
        mustQuery(env.container, '[data-testid="story-timeline-add-fact-toggle-btn"]').click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      act(() => {
        mustQuery(env.container, '[data-testid="story-timeline-inspector-tab-binding"]').click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // External handler registered below still fires after panel unmounts
      const outerEsc = vi.fn();
      const unregOuter = registerModalEscapeHandler(outerEsc);
      act(() => {
        env.root.render(null);
      });
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(outerEsc).toHaveBeenCalledTimes(1);
      unregOuter();
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      removePriority();
    }
  });

  it("シナリオ 3: 非同期排他・clipboard 未定義/reject・FileReader フォールバック・5MB 超過クリア・遅延 revoke 清掃・部分失敗 alert・無効ボタン", async () => {
    vi.useFakeTimers();
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => {
        const u = `blob:test-${createdUrls.length + 1}`;
        createdUrls.push(u);
        return u;
      }),
      revokeObjectURL: vi.fn((u: string) => {
        revokedUrls.push(u);
      }),
    });
    env.doc.onAnchorCreated = (el) => {
      el.onAnchorClick = () => {};
    };

    seedConsistencyDemo(CONTEXT_A);
    renderConsistency(env, CONTEXT_A);
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-exchange-toggle-btn"]').click();
    });

    // Clipboard undefined -> role="alert"
    vi.stubGlobal("navigator", {});
    await act(async () => {
      mustQuery(env.container, '[data-testid="consistency-export-copy-btn"]').click();
      await Promise.resolve();
    });
    expect(
      mustQuery(env.container, '[data-testid="consistency-exchange-feedback"]').getAttribute(
        "role",
      ),
    ).toBe("alert");

    // Clipboard double-click lock (only 1 call while pending)
    let resolveCopy: (() => void) | undefined;
    const writeText = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveCopy = res;
        }),
    );
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const copyBtn = mustQuery(env.container, '[data-testid="consistency-export-copy-btn"]');
    act(() => {
      copyBtn.click();
      copyBtn.click();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(copyBtn.disabled).toBe(true);
    await act(async () => {
      resolveCopy?.();
      await Promise.resolve();
    });
    expect(
      mustQuery(env.container, '[data-testid="consistency-exchange-feedback"]').getAttribute(
        "role",
      ),
    ).toBe("status");
    expect(copyBtn.disabled).toBe(false);

    // Download delayed revokeObjectURL cleanup on unmount (no double revoke)
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-export-download-btn"]').click();
    });
    expect(createdUrls).toHaveLength(1);
    expect(revokedUrls).toHaveLength(0);
    act(() => {
      env.root.render(null);
    });
    expect(revokedUrls).toEqual(["blob:test-1"]);
    vi.advanceTimersByTime(5000);
    expect(revokedUrls).toEqual(["blob:test-1"]);

    // Remount fresh for file import tests
    vi.useRealTimers();
    renderConsistency(env, CONTEXT_A);
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-exchange-toggle-btn"]').click();
    });
    const fileInput = mustQuery(env.container, 'input[type="file"]');
    const importTextarea = mustQuery(env.container, '[data-testid="consistency-import-input"]');
    const importSubmitBtn = mustQuery(
      env.container,
      '[data-testid="consistency-import-submit-btn"]',
    );

    // Seed old JSON, then pick >5MB file -> clears stale importJsonText + alert
    act(() => {
      typeValue(importTextarea, '{"stale":true}');
    });
    const bigFile = { name: "big.json", size: 6 * 1024 * 1024, text: async () => "{}" };
    fileInput.files = [bigFile];
    await act(async () => {
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
      await Promise.resolve();
    });
    expect(importTextarea.value).toBe("");
    expect(
      mustQuery(env.container, '[data-testid="consistency-exchange-feedback"]').getAttribute(
        "role",
      ),
    ).toBe("alert");

    // FileReader fallback when file.text is unavailable
    class FakeFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      readAsText() {
        this.result = JSON.stringify({ format: CONSISTENCY_PACK_FORMAT, version: 1, items: [] });
        setTimeout(() => this.onload?.(), 5);
      }
    }
    vi.stubGlobal("FileReader", FakeFileReader);
    const noTextFile = { name: "legacy.json", size: 100 };
    fileInput.files = [noTextFile];
    act(() => {
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
    });
    expect(importSubmitBtn.disabled).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(importSubmitBtn.disabled).toBe(false);
    expect(importTextarea.value).toContain(CONSISTENCY_PACK_FORMAT);
    expect(
      mustQuery(env.container, '[data-testid="consistency-exchange-feedback"]').getAttribute(
        "role",
      ),
    ).toBe("status");

    // Partial import failure must NOT show role="status" ok
    const finding = mustQuery(
      env.container,
      '[data-testid="consistency-finding-item-premature_knowledge"]',
    );
    expect(finding).toBeDefined();
    vi.spyOn(storyConsistencyActions, "registerIntentionalException").mockReturnValue({
      ok: false,
      errorJa: "強制失敗",
    });
    const exportPreview = mustQuery(env.container, '[data-testid="consistency-export-preview"]');
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-export-format-json"]').click();
    });
    const parsedPack = JSON.parse(exportPreview.value) as {
      format: string;
      version: number;
      items: Array<Record<string, unknown>>;
    };
    const openItem = parsedPack.items.find((item) => item.disposition === "open");
    if (!openItem) throw new Error("expected exported open item");
    const forceExcPack = JSON.stringify({
      format: CONSISTENCY_PACK_FORMAT,
      version: 1,
      items: [{ ...openItem, disposition: "intentional_exception", exceptionReason: "理由あり" }],
    });
    act(() => {
      typeValue(mustQuery(env.container, '[data-testid="consistency-import-policy"]'), "overwrite");
      typeValue(importTextarea, forceExcPack);
    });
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-import-submit-btn"]').click();
    });
    expect(
      mustQuery(env.container, '[data-testid="consistency-exchange-feedback"]').getAttribute(
        "role",
      ),
    ).toBe("alert");

    // StoryTimelinePanel top-level alert when upsertFact fails with no visibleEntries + exchange closed
    seedTimelineDemo(CONTEXT_A);
    renderTimeline(env, CONTEXT_A, { emptyEntries: true });
    act(() => {
      mustQuery(env.container, '[data-testid="story-timeline-add-fact-toggle-btn"]').click();
    });
    const factLabel = mustQuery(env.container, '[data-testid="story-timeline-new-fact-label"]');
    act(() => {
      typeValue(factLabel, "対象なし知識");
    });
    act(() => {
      mustQuery(env.container, '[data-testid="story-timeline-submit-fact-btn"]').click();
    });
    const tlBanner = mustQuery(env.container, '[data-testid="story-timeline-feedback-banner"]');
    expect(tlBanner.getAttribute("role")).toBe("alert");
    expect(factLabel.value).toBe("対象なし知識");

    // StoryTimelinePanel partial import failure shows alert
    renderTimeline(env, CONTEXT_A);
    act(() => {
      mustQuery(env.container, '[data-testid="story-timeline-exchange-toggle-btn"]').click();
    });
    vi.spyOn(storyTimelineActions, "upsertEvent").mockReturnValue(null);
    const tlPack = JSON.stringify({
      format: STORY_TIMELINE_PACK_FORMAT,
      version: 1,
      events: [{ title: "失敗イベント", dateLabel: "第9年", category: "milestone" }],
      facts: [],
    });
    act(() => {
      typeValue(mustQuery(env.container, '[data-testid="story-timeline-import-input"]'), tlPack);
    });
    act(() => {
      mustQuery(env.container, '[data-testid="story-timeline-import-submit-btn"]').click();
    });
    expect(
      mustQuery(env.container, '[data-testid="story-timeline-exchange-feedback"]').getAttribute(
        "role",
      ),
    ).toBe("alert");
    expect(env.container.querySelector('[role="status"]')).toBeNull();
  });

  it("シナリオ 4: 作品/context 切替時の全下書き・lastSnapshot 清掃と遅延非同期 resolve/reject 遮断、対象切替時の下書き消去", async () => {
    seedConsistencyDemo(CONTEXT_A);
    renderConsistency(env, CONTEXT_A);

    // Open exchange drawer + start slow file read that will reject AFTER scope switch
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-exchange-toggle-btn"]').click();
    });
    const fileInput = mustQuery(env.container, 'input[type="file"]');
    let rejectOldRead: ((err: Error) => void) | undefined;
    const slowFile = {
      name: "old.json",
      size: 100,
      text: () =>
        new Promise<string>((_res, rej) => {
          rejectOldRead = rej;
        }),
    };
    fileInput.files = [slowFile];
    act(() => {
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
    });

    // Switch finding clears exception reason & decision note
    const reasonInput = mustQuery(
      env.container,
      '[data-testid="consistency-exception-reason-input"]',
    );
    const noteInput = mustQuery(env.container, "#consistency-decision-note");
    act(() => {
      typeValue(reasonInput, "古い指摘の理由");
      typeValue(noteInput, "古い指摘のメモ");
    });
    act(() => {
      mustQuery(env.container, '[data-testid="consistency-filter-kind-missing_setting"]').click();
    });
    expect(
      mustQuery(env.container, '[data-testid="consistency-exception-reason-input"]').value,
    ).toBe("");
    expect(mustQuery(env.container, "#consistency-decision-note").value).toBe("");

    // Switch context to CONTEXT_B (standalone prop change, without workspace syncContext)
    renderConsistency(env, CONTEXT_B);
    expect(env.container.querySelector('[data-testid="consistency-exchange-drawer"]')).toBeNull();
    expect(env.container.querySelector('[data-testid="consistency-feedback-banner"]')).toBeNull();

    // Old epoch reject must NOT pollute CONTEXT_B
    await act(async () => {
      rejectOldRead?.(new Error("old scope failed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(env.container.querySelector('[role="alert"]')).toBeNull();
    expect(env.container.querySelector('[data-testid="consistency-exchange-feedback"]')).toBeNull();

    // StoryTimelinePanel cut switch clears bindingNoteDraft & delayed async resolve is ignored after context switch
    seedTimelineDemo(CONTEXT_A);
    renderTimeline(env, CONTEXT_A);
    act(() => {
      mustQuery(env.container, '[data-testid="story-timeline-inspector-tab-binding"]').click();
      mustQuery(env.container, '[data-testid="story-timeline-add-event-toggle-btn"]').click();
      mustQuery(env.container, '[data-testid="story-timeline-exchange-toggle-btn"]').click();
    });
    const bindingNoteInput = mustQuery(
      env.container,
      'input[placeholder="迷っている理由メモ（任意）"]',
    );
    act(() => {
      typeValue(bindingNoteInput, "旧カットの迷いメモ");
    });
    expect(bindingNoteInput.value).toBe("旧カットの迷いメモ");
    const cutRows = env.container.querySelectorAll('[data-testid="story-timeline-cut-row"]');
    const secondCutBtn = cutRows[1]?.querySelector("button");
    if (!secondCutBtn) throw new Error("expected second cut row button");
    act(() => {
      secondCutBtn.click();
    });
    expect(mustQuery(env.container, 'input[placeholder="迷っている理由メモ（任意）"]').value).toBe(
      "",
    );

    // Start slow file read that RESOLVES after context switch
    const tlFileInput = mustQuery(env.container, 'input[type="file"]');
    let resolveOldTlRead: ((text: string) => void) | undefined;
    tlFileInput.files = [
      {
        name: "old-tl.json",
        size: 100,
        text: () =>
          new Promise<string>((res) => {
            resolveOldTlRead = res;
          }),
      },
    ];
    act(() => {
      fireReactProp(tlFileInput, "onChange", { currentTarget: tlFileInput, target: tlFileInput });
    });

    const newEventTitle = mustQuery(
      env.container,
      '[data-testid="story-timeline-new-event-title"]',
    );
    act(() => {
      typeValue(newEventTitle, "切替前の下書き出来事");
    });
    // Switch context to CONTEXT_B
    act(() => {
      storyTimelineActions.syncContext(CONTEXT_B);
    });
    renderTimeline(env, CONTEXT_B);
    await act(async () => {
      resolveOldTlRead?.('{"stale":"resolved"}');
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(env.container.querySelector('[data-testid="story-timeline-add-event-form"]')).toBeNull();
    expect(
      env.container.querySelector('[data-testid="story-timeline-exchange-drawer"]'),
    ).toBeNull();
    expect(env.container.querySelector('[role="status"]')).toBeNull();
    expect(env.container.querySelector('[role="alert"]')).toBeNull();
  });

  it("シナリオ 5: 両パネルの静的品質・明暗トークン統一・スマホ幅縦積み・既存互換", () => {
    const consistSrc = readFileSync(CONSISTENCY_SRC_PATH, "utf8");
    const timelineSrc = readFileSync(TIMELINE_SRC_PATH, "utf8");

    const forbiddenPatterns: RegExp[] = [
      /text-\[(?:[0-9]|9\.\d+|10\.5|11\.5)px\]/,
      /disabled:opacity-(?!100\b)\d+/,
      /#[0-9a-fA-F]{3,8}\b/,
      /rgba?\(/,
      /bg-\[#/,
      /hover:brightness-/,
      /hover:text-\[var\(--status-danger\)\]/,
      /var\(--[a-z0-9-]+\)\s*\/\s*\d+/,
      /type="number"/,
      /\btext-white\b/,
    ];

    for (const [label, src] of [
      ["StoryConsistencyPanel", consistSrc],
      ["StoryTimelinePanel", timelineSrc],
    ] as const) {
      for (const re of forbiddenPatterns) {
        expect(src, `${label} matched forbidden pattern ${re}`).not.toMatch(re);
      }
      expect(src).toContain("--select-border-disabled");
      expect(src).toContain("--select-bg-disabled");
      expect(src).toContain("--select-fg-disabled");
      expect(src).toContain("shrink-0 whitespace-nowrap");
      expect(src).toContain("registerModalEscapeHandler");
      expect(src).toContain("isImeComposingKeyEvent");
    }

    expect(timelineSrc).toContain("grid-cols-1 overflow-y-auto lg:grid-cols-12 lg:overflow-hidden");
    expect(timelineSrc).toContain('data-testid="story-timeline-feedback-banner"');
    expect(consistSrc).toContain('role={actionFeedback.tone === "error" ? "alert" : "status"}');
  });
});
