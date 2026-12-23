import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleStudioPriorityShortcutKeyDown,
  hasActiveModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  bibleVersionActions,
  getShotCastingState,
  getWorldBibleState,
  getWorldGraphMapState,
  isEntryVisibleInContext,
  ShotCastingBoard,
  shotCastingActions,
  type WorldBibleContext,
  WorldGraphPanel,
  worldBibleActions,
  worldGraphMapActions,
} from "../features/bible";
import { SHOT_CASTING_PACK_SCHEMA } from "../features/bible/shotCastingExport";
import { WORLD_GRAPH_PACK_FORMAT } from "../features/bible/worldGraphExport";

const REPO_ROOT = process.cwd();
const CASTING_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/ShotCastingBoard.tsx");
const GRAPH_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/WorldGraphPanel.tsx");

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
  visibilityState: "visible" | "hidden" = "visible";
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

class MockWindow {
  private listeners = new Map<string, ListenerEntry[]>();
  document: TestDocument;
  Element = TestElement;
  HTMLElement = TestElement;
  HTMLIFrameElement = class HTMLIFrameElement extends TestElement {};
  Node = TestNode;
  setTimeout = (...args: Parameters<typeof globalThis.setTimeout>) =>
    globalThis.setTimeout(...args);
  clearTimeout = (...args: Parameters<typeof globalThis.clearTimeout>) =>
    globalThis.clearTimeout(...args);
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
  dispatchListeners(type: string, ev: Record<string, unknown>) {
    let stoppedImmediate = false;
    const wrapped = {
      ...ev,
      stopImmediatePropagation() {
        stoppedImmediate = true;
        if (typeof ev.stopImmediatePropagation === "function") {
          (ev.stopImmediatePropagation as () => void)();
        }
      },
      preventDefault() {
        if (typeof ev.preventDefault === "function") (ev.preventDefault as () => void)();
      },
    };
    const list = [...(this.listeners.get(type) ?? [])];
    for (const item of list) {
      if (item.capture) {
        item.fn(wrapped);
        if (stoppedImmediate) return;
      }
    }
    for (const item of list) {
      if (!item.capture) {
        item.fn(wrapped);
        if (stoppedImmediate) return;
      }
    }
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
  if (!found) throw new Error(`Expected element matching "${selector}"`);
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
): { stoppedProp: boolean; prevented: boolean } {
  let stoppedProp = false;
  let prevented = false;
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
    nativeEvent: {
      isComposing: Boolean(options?.isComposing),
      keyCode: options?.keyCode ?? 0,
      stopImmediatePropagation() {},
    },
  });
  return { stoppedProp, prevented };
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

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeStudio(): StudioStateController {
  return {
    workspace: "photo",
    activeStudioMode: "bible",
    exportModalOpen: false,
    setExportModalOpen: vi.fn(),
    isDirty: false,
    project: null,
  } as unknown as StudioStateController;
}

const CONTEXT_A: WorldBibleContext = {
  projectId: "proj_qa_a",
  projectTitle: "作品A",
  seriesId: "series_qa_a",
  seriesTitle: "シリーズA",
  sharedScopeId: "shared_qa_a",
  episodeId: "ep_a_1",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

const CONTEXT_B: WorldBibleContext = {
  projectId: "proj_qa_b",
  projectTitle: "作品B",
  seriesId: "series_qa_b",
  seriesTitle: "シリーズB",
  sharedScopeId: "shared_qa_b",
  episodeId: "ep_b_1",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

let doc: TestDocument;
let win: MockWindow;
let container: TestElement;
let root: Root;
let consoleErrors: string[] = [];
let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

function installStudioPriorityCapture() {
  const studio = makeFakeStudio();
  const listener = (ev: unknown) => {
    const e = ev as {
      key: string;
      code?: string;
      metaKey?: boolean;
      ctrlKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
      repeat?: boolean;
      isComposing?: boolean;
      keyCode?: number;
      target: EventTarget | null;
      preventDefault: () => void;
      stopImmediatePropagation?: () => void;
    };
    handleStudioPriorityShortcutKeyDown(
      {
        key: e.key,
        code: e.code ?? e.key,
        metaKey: Boolean(e.metaKey),
        ctrlKey: Boolean(e.ctrlKey),
        shiftKey: Boolean(e.shiftKey),
        altKey: Boolean(e.altKey),
        repeat: Boolean(e.repeat),
        isComposing: Boolean(e.isComposing),
        keyCode: e.keyCode ?? 0,
        target: e.target,
        preventDefault: e.preventDefault,
        stopImmediatePropagation: e.stopImmediatePropagation,
      },
      studio,
      { activeStudioMode: "bible" },
    );
  };
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener("keydown", listener, true);
}

function dispatchWindowEscape(options?: {
  target?: TestElement | null;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}) {
  const target = options?.target ?? doc.activeElement ?? doc.body;
  let prevented = false;
  let stopped = false;
  win.dispatchListeners("keydown", {
    key: "Escape",
    code: "Escape",
    repeat: Boolean(options?.repeat),
    isComposing: Boolean(options?.isComposing),
    keyCode: options?.keyCode ?? 0,
    target,
    preventDefault() {
      prevented = true;
    },
    stopImmediatePropagation() {
      stopped = true;
    },
  });
  if (!stopped && !hasActiveModalEscapeHandler() && target) {
    pressKey(target, "Escape", {
      repeat: options?.repeat,
      isComposing: options?.isComposing,
      keyCode: options?.keyCode,
    });
  }
  return { prevented };
}

function dispatchEscapeKeyUp() {
  win.dispatchListeners("keyup", { key: "Escape", code: "Escape", target: doc.body });
}

beforeEach(() => {
  doc = new TestDocument();
  win = new MockWindow(doc);
  doc.defaultView = win as unknown as Record<string, unknown>;
  container = doc.createElement("div");
  doc.body.appendChild(container);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("HTMLElement", TestElement);
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("localStorage", createMemoryStorage());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  consoleErrors = [];
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map((a) => String(a)).join(" "));
  });
  worldBibleActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  worldGraphMapActions.resetAllForTests();
  root = createRoot(container as unknown as HTMLElement);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  expect(hasActiveModalEscapeHandler()).toBe(false);
  expect(consoleErrors.filter((m) => m.includes("not wrapped in act"))).toEqual([]);
  consoleErrorSpy.mockRestore();
  worldGraphMapActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function seedCasting(ctx: WorldBibleContext) {
  worldBibleActions.syncContext(ctx, { seedIfEmpty: false });
  shotCastingActions.syncContext(ctx);
  const aoi1 = worldBibleActions.addEntry({ kind: "character", title: "主人公 アオイ" });
  const aoi2 = worldBibleActions.addEntry({ kind: "character", title: "主人公 アオイ" });
  const cut = shotCastingActions.addManualCut({ name: "C01_導入", durationMs: 3000 });
  shotCastingActions.addCastSubject("cut", cut.clipId, {
    entryId: aoi1.entryId,
    subjectKind: "character",
    fallbackTitle: "主人公 アオイ",
  });
  shotCastingActions.addCastSubject("cut", cut.clipId, {
    entryId: aoi2.entryId,
    subjectKind: "character",
    fallbackTitle: "主人公 アオイ",
  });
  const entries = getWorldBibleState().entries.filter((e) => isEntryVisibleInContext(e, ctx));
  return { entries, cut };
}

function seedGraph(ctx: WorldBibleContext) {
  worldBibleActions.syncContext(ctx, { seedIfEmpty: false });
  shotCastingActions.syncContext(ctx);
  worldGraphMapActions.syncContext(ctx);
  const aoi = worldBibleActions.addEntry({
    kind: "character",
    title: "アオイ",
    rules: ["同一ルール", "同一ルール"],
  });
  const ren = worldBibleActions.addEntry({ kind: "character", title: "レン" });
  const org = worldBibleActions.addEntry({ kind: "organization", title: "警備隊" });
  const rule = worldBibleActions.addEntry({ kind: "world_rule", title: "夜間条約" });
  const rel = worldGraphMapActions.upsertRelation({
    sourceEntryId: aoi.entryId,
    targetEntryId: ren.entryId,
    label: "対立",
    direction: "directed",
    category: "rivalry",
    evidenceEntryId: rule.entryId,
  });
  const entries = getWorldBibleState().entries.filter((e) => isEntryVisibleInContext(e, ctx));
  return { aoi, ren, org, rule, rel, entries };
}

describe("場面割り当て表（ShotCastingBoard）全面 QA シナリオ (Issue #1062)", () => {
  it("シナリオ 1 & 4: 入力検証（空白/制御文字/80・81境界/40・41境界/120・121境界）、5MB UTF-8 上限、重複キーエラーゼロ", async () => {
    const { entries } = seedCasting(CONTEXT_A);
    await act(async () => {
      root.render(
        createElement(ShotCastingBoard, {
          context: CONTEXT_A,
          bibleEntries: entries,
          timeline: null,
        }),
      );
    });

    // 重複表示名バッジでも React 重複キーエラーゼロ
    expect(consoleErrors.filter((m) => m.includes("same key"))).toEqual([]);

    // 場面追加フォーム検証
    await act(async () => {
      mustQuery(container, '[data-testid="casting-add-scene-toggle-btn"]').click();
    });
    const sceneTitle = mustQuery(container, '[data-testid="casting-new-scene-title"]');
    const sceneTag = mustQuery(container, '[data-testid="casting-new-scene-tag"]');
    const sceneSubmit = mustQuery(container, '[data-testid="casting-new-scene-submit"]');

    await act(async () => {
      typeValue(sceneTitle, "   ");
    });
    await act(async () => {
      sceneSubmit.click();
    });
    expect(
      mustQuery(container, '[data-testid="casting-new-scene-error"]').getAttribute("role"),
    ).toBe("alert");

    await act(async () => {
      typeValue(sceneTitle, "回想\u0000場面");
    });
    await act(async () => {
      sceneSubmit.click();
    });
    expect(mustQuery(container, '[data-testid="casting-new-scene-error"]').textContent).toContain(
      "制御文字",
    );

    await act(async () => {
      typeValue(sceneTitle, "あ".repeat(81));
    });
    await act(async () => {
      sceneSubmit.click();
    });
    expect(mustQuery(container, '[data-testid="casting-new-scene-error"]').textContent).toContain(
      "80 文字以内",
    );

    await act(async () => {
      typeValue(sceneTitle, "あ".repeat(80));
      typeValue(sceneTag, "タ".repeat(41));
    });
    await act(async () => {
      sceneSubmit.click();
    });
    expect(mustQuery(container, '[data-testid="casting-new-scene-error"]').textContent).toContain(
      "40 文字以内",
    );

    await act(async () => {
      typeValue(sceneTag, "タ".repeat(40));
    });
    await act(async () => {
      sceneSubmit.click();
    });
    expect(container.querySelector('[data-testid="casting-new-scene-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="casting-new-scene-title"]')).toBeNull();
    expect(getShotCastingState().document.scenes).toHaveLength(1);

    // カット追加フォーム検証（81 拒否 / 80 成功）
    await act(async () => {
      mustQuery(container, '[data-testid="casting-add-cut-toggle-btn"]').click();
    });
    const cutInput = mustQuery(container, '[data-testid="casting-new-cut-name"]');
    const cutSubmit = mustQuery(container, '[data-testid="casting-new-cut-submit"]');
    await act(async () => {
      typeValue(cutInput, "c".repeat(81));
    });
    await act(async () => {
      cutSubmit.click();
    });
    expect(mustQuery(container, '[data-testid="casting-new-cut-error"]').getAttribute("role")).toBe(
      "alert",
    );
    await act(async () => {
      typeValue(cutInput, "c".repeat(80));
    });
    await act(async () => {
      cutSubmit.click();
    });
    expect(container.querySelector('[data-testid="casting-new-cut-name"]')).toBeNull();

    // 直接追加（人物/商品）検証（制御文字・衣装121拒否・120成功）
    const castTitle = mustQuery(container, '[data-testid="casting-custom-title-input"]');
    const castCostume = mustQuery(container, '[data-testid="casting-custom-costume-input"]');
    const castAdd = mustQuery(container, '[data-testid="casting-custom-add-btn"]');
    await act(async () => {
      typeValue(castTitle, "レン\u0007");
    });
    await act(async () => {
      castAdd.click();
    });
    expect(mustQuery(container, '[data-testid="casting-custom-cast-error"]').textContent).toContain(
      "制御文字",
    );
    await act(async () => {
      typeValue(castTitle, "レ".repeat(80));
      typeValue(castCostume, "衣".repeat(121));
    });
    await act(async () => {
      castAdd.click();
    });
    expect(mustQuery(container, '[data-testid="casting-custom-cast-error"]').textContent).toContain(
      "120 文字以内",
    );
    await act(async () => {
      typeValue(castCostume, "衣".repeat(120));
    });
    await act(async () => {
      castAdd.click();
    });
    expect(container.querySelector('[data-testid="casting-custom-cast-error"]')).toBeNull();

    // 書出・共有ドロワー: マルチバイト 5 MB 超拒否（length < 5MB でも UTF-8 > 5MB）・破損 JSON で入力保持
    await act(async () => {
      mustQuery(container, '[data-testid="casting-exchange-toggle"]').click();
    });
    const textarea = mustQuery(container, '[data-testid="casting-exchange-textarea"]');
    const oversizedUtf8 = "あ".repeat(1_800_000); // ~5.4 MB UTF-8, < 2M chars
    await act(async () => {
      typeValue(textarea, oversizedUtf8);
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-import-btn"]').click();
    });
    const oversizedFb = mustQuery(container, '[data-testid="casting-exchange-feedback"]');
    expect(oversizedFb.getAttribute("role")).toBe("alert");
    expect(oversizedFb.textContent).toContain("5 MB");
    expect(textarea.value).toBe(oversizedUtf8);

    await act(async () => {
      typeValue(textarea, "{broken");
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-import-btn"]').click();
    });
    expect(
      mustQuery(container, '[data-testid="casting-exchange-feedback"]').getAttribute("role"),
    ).toBe("alert");
    expect(textarea.value).toBe("{broken");
  });

  it("シナリオ 2: 実 useStudioShortcuts capture 下で IME 保護・検索クリア優先 Escape LIFO・長押しラッチ・blur 下書き保持・誤封鎖ゼロ", async () => {
    const detach = installStudioPriorityCapture();
    try {
      const { entries } = seedCasting(CONTEXT_A);
      await act(async () => {
        root.render(
          createElement(ShotCastingBoard, {
            context: CONTEXT_A,
            bibleEntries: entries,
            timeline: null,
          }),
        );
      });

      expect(hasActiveModalEscapeHandler()).toBe(false);

      // ドロワー・場面追加・カット追加を開き、検索語も入力
      await act(async () => {
        mustQuery(container, '[data-testid="casting-exchange-toggle"]').click();
        mustQuery(container, '[data-testid="casting-add-scene-toggle-btn"]').click();
        mustQuery(container, '[data-testid="casting-add-cut-toggle-btn"]').click();
      });
      const searchInput = mustQuery(container, '[data-testid="casting-search-input"]');
      const sceneInput = mustQuery(container, '[data-testid="casting-new-scene-title"]');
      await act(async () => {
        typeValue(sceneInput, "編集中下書き");
        searchInput.focus();
        typeValue(searchInput, "アオイ");
      });

      // window blur で編集下書きが消えないこと
      await act(async () => {
        win.dispatchListeners("blur", {});
      });
      expect(sceneInput.value).toBe("編集中下書き");

      // IME 変換中の Enter は作成せず、Escape もクリアしない
      const beforeSceneCount = getShotCastingState().document.scenes.length;
      await act(async () => {
        pressKey(sceneInput, "Enter", { isComposing: true });
        pressKey(sceneInput, "Enter", { keyCode: 229 });
        dispatchWindowEscape({ target: searchInput, isComposing: true });
        dispatchWindowEscape({ target: searchInput, keyCode: 229 });
      });
      expect(getShotCastingState().document.scenes).toHaveLength(beforeSceneCount);
      expect(searchInput.value).toBe("アオイ");

      // 1回目 Escape（検索欄フォーカス中）→ 検索クリアのみ
      await act(async () => {
        dispatchWindowEscape({ target: searchInput });
      });
      expect(searchInput.value).toBe("");
      expect(container.querySelector('[data-testid="casting-new-scene-title"]')).not.toBeNull();

      // 長押し repeat / keyup 前の再押下では下層フォームを閉じない
      await act(async () => {
        dispatchWindowEscape({ target: doc.body, repeat: true });
        dispatchWindowEscape({ target: doc.body });
      });
      expect(container.querySelector('[data-testid="casting-new-scene-title"]')).not.toBeNull();

      // keyup 後 → 場面追加を閉じる
      await act(async () => {
        dispatchEscapeKeyUp();
        dispatchWindowEscape({ target: doc.body });
      });
      expect(container.querySelector('[data-testid="casting-new-scene-title"]')).toBeNull();
      expect(container.querySelector('[data-testid="casting-new-cut-name"]')).not.toBeNull();

      // visibilitychange hidden でラッチ解除 → カット追加を閉じる
      await act(async () => {
        doc.visibilityState = "hidden";
        doc.dispatchListeners("visibilitychange", {});
        doc.visibilityState = "visible";
        dispatchWindowEscape({ target: doc.body });
      });
      expect(container.querySelector('[data-testid="casting-new-cut-name"]')).toBeNull();
      expect(container.querySelector('[data-testid="casting-exchange-drawer"]')).not.toBeNull();

      // 非フォーカス状態でも検索語が入っていれば Escape で検索クリアを優先
      await act(async () => {
        dispatchEscapeKeyUp();
        typeValue(searchInput, "非フォーカス検索");
        doc.activeElement = doc.body;
      });
      await act(async () => {
        dispatchWindowEscape({ target: doc.body });
      });
      expect(searchInput.value).toBe("");
      expect(container.querySelector('[data-testid="casting-exchange-drawer"]')).not.toBeNull();

      // 最後にもう1回 Escape でドロワーが閉じ、ショートカット封鎖がゼロになる
      await act(async () => {
        dispatchEscapeKeyUp();
        dispatchWindowEscape({ target: doc.body });
      });
      expect(container.querySelector('[data-testid="casting-exchange-drawer"]')).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // フォーム・ドロワー全閉＋検索欄フォーカス中のみでの Escape 検索クリア → ショートカット封鎖ゼロ
      await act(async () => {
        dispatchEscapeKeyUp();
        searchInput.focus();
        typeValue(searchInput, "単独検索");
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);
      await act(async () => {
        dispatchWindowEscape({ target: searchInput });
      });
      expect(searchInput.value).toBe("");
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // 管理情報を開いたまま非カット階層（作品）へ移っても Escape ハンドラが残留せず、
      // その状態で書出ドロワーを開けば 1 回の Escape で即座に閉じる
      await act(async () => {
        dispatchEscapeKeyUp();
        mustQuery(container, '[data-testid="casting-cut-admin-info-toggle"]').click();
      });
      expect(
        container.querySelector('[data-testid="casting-cut-admin-info-panel"]'),
      ).not.toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(true);
      await act(async () => {
        mustQuery(container, '[data-testid="casting-scope-project"]').click();
      });
      expect(container.querySelector('[data-testid="casting-cut-admin-info-panel"]')).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);
      await act(async () => {
        mustQuery(container, '[data-testid="casting-exchange-toggle"]').click();
      });
      expect(container.querySelector('[data-testid="casting-exchange-drawer"]')).not.toBeNull();
      await act(async () => {
        dispatchWindowEscape({ target: doc.body });
      });
      expect(container.querySelector('[data-testid="casting-exchange-drawer"]')).toBeNull();
      expect(hasActiveModalEscapeHandler()).toBe(false);
    } finally {
      detach();
    }
  });

  it("シナリオ 3: 管理識別子コピーの実解決ガード・A→B→A 世代トークン遮断・部分警告 alert／正常 skip status・ストア例外ガード", async () => {
    vi.useFakeTimers();
    const { entries, cut } = seedCasting(CONTEXT_A);
    const pendingCopy1 = createDeferred<void>();
    const pendingCopy2 = createDeferred<void>();
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockReturnValueOnce(pendingCopy1.promise)
      .mockReturnValueOnce(pendingCopy2.promise);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await act(async () => {
      root.render(
        createElement(ShotCastingBoard, {
          context: CONTEXT_A,
          bibleEntries: entries,
          timeline: null,
        }),
      );
    });

    // 1. 管理識別子コピー: 解決前は「コピー済み」にしない・連打も遮断
    await act(async () => {
      mustQuery(container, '[data-testid="casting-cut-admin-info-toggle"]').click();
    });
    const adminCopyBtn = mustQuery(container, '[data-testid="casting-cut-admin-copy-btn"]');
    await act(async () => {
      adminCopyBtn.click();
      adminCopyBtn.click();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(adminCopyBtn.textContent).not.toContain("コピー済み");

    await act(async () => {
      pendingCopy1.resolve(undefined);
    });
    expect(adminCopyBtn.textContent).toContain("コピー済み");

    // 1b. カットのみ切替時: 管理コピー表示・通知・タイマーは清掃し、検索語・exchangeText・exchangeFeedback は保持
    await act(async () => {
      const cut2 = shotCastingActions.addManualCut({ name: "C02_次カット", durationMs: 2000 });
      shotCastingActions.selectScope("cut", { clipId: cut.clipId });
      expect(cut2.clipId).not.toBe(cut.clipId);
    });
    await act(async () => {
      typeValue(mustQuery(container, '[data-testid="casting-search-input"]'), "C0");
      mustQuery(container, '[data-testid="casting-exchange-toggle"]').click();
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-export-btn"]').click();
    });
    const keptExchangeText = mustQuery(
      container,
      '[data-testid="casting-exchange-textarea"]',
    ).value;
    const allCutButtons = container
      .querySelectorAll('[data-testid^="casting-cut-"]')
      .filter((el) => {
        const tid = el.getAttribute("data-testid") ?? "";
        return (
          !tid.includes("admin") &&
          !tid.includes("scene") &&
          !tid.includes("override") &&
          !tid.includes("exclude")
        );
      });
    const secondCutBtn = allCutButtons[1];
    if (!secondCutBtn) throw new Error("Expected second cut button");
    await act(async () => {
      secondCutBtn.click();
    });
    expect(adminCopyBtn.textContent).not.toContain("コピー済み");
    expect(container.querySelector('[data-testid="casting-cut-admin-feedback"]')).toBeNull();
    expect(mustQuery(container, '[data-testid="casting-search-input"]').value).toBe("C0");
    expect(mustQuery(container, '[data-testid="casting-exchange-textarea"]').value).toBe(
      keptExchangeText,
    );
    expect(container.querySelector('[data-testid="casting-exchange-feedback"]')).not.toBeNull();

    // 元のカットへ戻して 1500ms 経過（残留タイマーなし）＋ sharedScopeId undefined <-> null 切替で清掃されること
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    await act(async () => {
      root.render(
        createElement(ShotCastingBoard, {
          context: { ...CONTEXT_A, sharedScopeId: undefined },
          bibleEntries: entries,
          timeline: null,
        }),
      );
    });
    await act(async () => {
      root.render(
        createElement(ShotCastingBoard, {
          context: { ...CONTEXT_A, sharedScopeId: null },
          bibleEntries: entries,
          timeline: null,
        }),
      );
    });
    expect(container.querySelector('[data-testid="casting-exchange-drawer"]')).toBeNull();
    expect(mustQuery(container, '[data-testid="casting-search-input"]').value).toBe("");

    // 2. A → B → A 切替時に古い pending コピー応答を遮断
    await act(async () => {
      mustQuery(container, '[data-testid="casting-exchange-toggle"]').click();
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-export-btn"]').click();
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-export-copy-btn"]').click();
    });
    expect(writeText).toHaveBeenCalledTimes(2);

    // A -> B -> A
    await act(async () => {
      root.render(
        createElement(ShotCastingBoard, {
          context: CONTEXT_B,
          bibleEntries: [],
          timeline: null,
        }),
      );
    });
    // 切替で検索やドロワーが閉じている
    expect(container.querySelector('[data-testid="casting-exchange-drawer"]')).toBeNull();

    await act(async () => {
      root.render(
        createElement(ShotCastingBoard, {
          context: CONTEXT_A,
          bibleEntries: entries,
          timeline: null,
        }),
      );
    });
    // 初回 A の遅れて失敗した reject が戻っても A(2回目) に警告を出さない
    await act(async () => {
      pendingCopy2.reject(new Error("stale failure"));
    });
    expect(container.querySelector('[data-testid="casting-exchange-feedback"]')).toBeNull();

    // 3. 部分警告は role="alert"、純粋な重複 skip は role="status"
    await act(async () => {
      mustQuery(container, '[data-testid="casting-exchange-toggle"]').click();
    });
    const textarea = mustQuery(container, '[data-testid="casting-exchange-textarea"]');
    await act(async () => {
      typeValue(
        textarea,
        JSON.stringify({
          schema: SHOT_CASTING_PACK_SCHEMA,
          scenes: [],
          cuts: [
            {
              name: cut.name,
              durationMs: 3000,
              cast: [],
            },
          ],
        }),
      );
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-import-btn"]').click();
    });
    expect(
      mustQuery(container, '[data-testid="casting-exchange-feedback"]').getAttribute("role"),
    ).toBe("status");

    await act(async () => {
      typeValue(
        textarea,
        JSON.stringify({
          schema: SHOT_CASTING_PACK_SCHEMA,
          scenes: [{ invalid: true }],
          cuts: [],
        }),
      );
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-import-btn"]').click();
    });
    expect(
      mustQuery(container, '[data-testid="casting-exchange-feedback"]').getAttribute("role"),
    ).toBe("alert");

    // 4. createScene 例外時にフォームが開いたまま入力保持・role="alert"
    const spyCreate = vi.spyOn(shotCastingActions, "createScene").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-add-scene-toggle-btn"]').click();
    });
    const sInput = mustQuery(container, '[data-testid="casting-new-scene-title"]');
    await act(async () => {
      typeValue(sInput, "保存失敗テスト");
    });
    await act(async () => {
      mustQuery(container, '[data-testid="casting-new-scene-submit"]').click();
    });
    expect(spyCreate).toHaveBeenCalledTimes(1);
    expect(sInput.value).toBe("保存失敗テスト");
    expect(
      mustQuery(container, '[data-testid="casting-new-scene-error"]').getAttribute("role"),
    ).toBe("alert");
  });
});

describe("人物・組織相関図（WorldGraphPanel）全面 QA シナリオ (Issue #1062)", () => {
  it("シナリオ 1 & 4: 入力検証（関係/所属フォーム・新設根拠メモ）、5MB上限とFileReaderフォールバック、重複キーゼロ", async () => {
    const { entries } = seedGraph(CONTEXT_A);
    await act(async () => {
      root.render(
        createElement(WorldGraphPanel, {
          context: CONTEXT_A,
          visibleEntries: entries,
          libraryEntries: [],
          castingDocument: getShotCastingState().document,
          onJumpToArticle: vi.fn(),
          onJumpToMapLocation: vi.fn(),
          onJumpToCastingCut: vi.fn(),
          onCreateEntry: vi.fn(),
        }),
      );
    });

    // ノード詳細の重複ルールでも React 重複キーエラーゼロ
    expect(consoleErrors.filter((m) => m.includes("same key"))).toEqual([]);

    // 関係追加フォーム検証
    await act(async () => {
      mustQuery(container, '[data-testid="world-graph-add-relation-btn"]').click();
    });
    const relLabel = mustQuery(container, '[data-testid="world-graph-rel-label-input"]');
    const relMemo = mustQuery(container, '[data-testid="world-graph-rel-evidence-note-input"]');
    const relSubmit = mustQuery(container, '[data-testid="world-graph-rel-submit-btn"]');

    await act(async () => {
      typeValue(relLabel, "ラベル\u0000");
    });
    await act(async () => {
      relSubmit.click();
    });
    expect(
      mustQuery(container, '[data-testid="world-graph-rel-form-error"]').getAttribute("role"),
    ).toBe("alert");
    await act(async () => {
      typeValue(relLabel, "a".repeat(81));
    });
    await act(async () => {
      relSubmit.click();
    });
    expect(
      mustQuery(container, '[data-testid="world-graph-rel-form-error"]').textContent,
    ).toContain("80 文字以内");
    await act(async () => {
      typeValue(relLabel, "a".repeat(80));
      typeValue(relMemo, "m".repeat(241));
    });
    await act(async () => {
      relSubmit.click();
    });
    expect(
      mustQuery(container, '[data-testid="world-graph-rel-form-error"]').textContent,
    ).toContain("240 文字以内");
    await act(async () => {
      typeValue(relMemo, "m".repeat(240));
    });
    await act(async () => {
      relSubmit.click();
    });
    expect(container.querySelector('[data-testid="world-graph-add-relation-form"]')).toBeNull();

    // 所属追加フォーム（新設の根拠メモ欄）検証 & 保存
    await act(async () => {
      mustQuery(container, '[data-testid="world-graph-add-affiliation-btn"]').click();
    });
    const affRole = mustQuery(container, '[data-testid="world-graph-aff-role-input"]');
    const affMemo = mustQuery(container, '[data-testid="world-graph-aff-evidence-note-input"]');
    const affSubmit = mustQuery(container, '[data-testid="world-graph-aff-submit-btn"]');

    await act(async () => {
      typeValue(affRole, "役職\u0007");
    });
    await act(async () => {
      affSubmit.click();
    });
    expect(
      mustQuery(container, '[data-testid="world-graph-aff-form-error"]').textContent,
    ).toContain("制御文字");
    await act(async () => {
      typeValue(affRole, "巡察官");
      typeValue(affMemo, "第4条根拠");
    });
    await act(async () => {
      affSubmit.click();
    });
    expect(container.querySelector('[data-testid="world-graph-add-affiliation-form"]')).toBeNull();
    expect(getWorldGraphMapState().document.affiliations[0]?.evidenceNote).toBe("第4条根拠");

    // 5 MB 超ファイル選択は importJsonText をクリアして role="alert"
    await act(async () => {
      mustQuery(container, '[data-testid="world-graph-exchange-toggle-btn"]').click();
    });
    const importInput = mustQuery(container, '[data-testid="world-graph-import-input"]');
    const fileInput = mustQuery(container, 'input[type="file"]');
    await act(async () => {
      typeValue(importInput, "残ってはいけない");
      fileInput.files = [{ name: "huge.json", size: 5 * 1024 * 1024 + 1, text: async () => "{}" }];
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
    });
    expect(importInput.value).toBe("");
    expect(
      mustQuery(container, '[data-testid="world-graph-exchange-feedback"]').getAttribute("role"),
    ).toBe("alert");

    // file.text() 未対応環境での FileReader フォールバック
    class MockFileReader {
      result: string | null = null;
      error: Error | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsText() {
        this.result = JSON.stringify({
          format: WORLD_GRAPH_PACK_FORMAT,
          version: 1,
          nodePositions: [],
          affiliations: [],
          relations: [],
        });
        this.onload?.();
      }
    }
    vi.stubGlobal("FileReader", MockFileReader);
    await act(async () => {
      fileInput.files = [{ name: "fallback.json", size: 120 }];
      fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
    });
    expect(importInput.value).toContain(WORLD_GRAPH_PACK_FORMAT);
    expect(
      mustQuery(container, '[data-testid="world-graph-exchange-feedback"]').getAttribute("role"),
    ).toBe("status");

    // 貼り付け JSON 破損時は importJsonText を保持して role="alert"
    await act(async () => {
      typeValue(importInput, "{broken-paste");
    });
    await act(async () => {
      mustQuery(container, '[data-testid="world-graph-import-submit-btn"]').click();
    });
    expect(importInput.value).toBe("{broken-paste");
    expect(
      mustQuery(container, '[data-testid="world-graph-exchange-feedback"]').getAttribute("role"),
    ).toBe("alert");
  });

  it("シナリオ 2 & 3: Escape LIFO・遅延 URL 解放＋アンマウント即解放・A→B→A 遮断・upsert null/例外ガード・部分警告", async () => {
    vi.useFakeTimers();
    const detach = installStudioPriorityCapture();
    const createObjectURL = vi.fn(() => "blob:world-graph-test-1");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    doc.onAnchorCreated = (el) => {
      el.onAnchorClick = () => {};
    };

    try {
      const { entries } = seedGraph(CONTEXT_A);
      await act(async () => {
        root.render(
          createElement(WorldGraphPanel, {
            context: CONTEXT_A,
            visibleEntries: entries,
            libraryEntries: [],
            castingDocument: getShotCastingState().document,
            onJumpToArticle: vi.fn(),
            onJumpToMapLocation: vi.fn(),
            onJumpToCastingCut: vi.fn(),
            onCreateEntry: vi.fn(),
          }),
        );
      });

      // 1. Escape LIFO（検索クリア優先 → 長押し抑止 → 1段ずつ閉鎖）
      await act(async () => {
        mustQuery(container, '[data-testid="world-graph-exchange-toggle-btn"]').click();
        mustQuery(container, '[data-testid="world-graph-add-relation-btn"]').click();
      });
      const searchInput = mustQuery(container, '[data-testid="world-graph-search-input"]');
      await act(async () => {
        typeValue(searchInput, "アオイ");
      });
      await act(async () => {
        dispatchWindowEscape({ target: doc.body });
      });
      expect(searchInput.value).toBe("");
      expect(
        container.querySelector('[data-testid="world-graph-add-relation-form"]'),
      ).not.toBeNull();
      await act(async () => {
        dispatchWindowEscape({ target: doc.body, repeat: true });
      });
      expect(
        container.querySelector('[data-testid="world-graph-add-relation-form"]'),
      ).not.toBeNull();
      await act(async () => {
        dispatchEscapeKeyUp();
        dispatchWindowEscape({ target: doc.body });
      });
      expect(container.querySelector('[data-testid="world-graph-add-relation-form"]')).toBeNull();
      expect(container.querySelector('[data-testid="world-graph-exchange-drawer"]')).not.toBeNull();

      // 2. upsertRelation null 返却時はフォーム保持＋role="alert"
      await act(async () => {
        mustQuery(container, '[data-testid="world-graph-add-relation-btn"]').click();
      });
      vi.spyOn(worldGraphMapActions, "upsertRelation").mockReturnValueOnce(null);
      await act(async () => {
        typeValue(
          mustQuery(container, '[data-testid="world-graph-rel-label-input"]'),
          "失敗する関係",
        );
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-graph-rel-submit-btn"]').click();
      });
      expect(mustQuery(container, '[data-testid="world-graph-rel-label-input"]').value).toBe(
        "失敗する関係",
      );
      expect(
        mustQuery(container, '[data-testid="world-graph-rel-form-error"]').getAttribute("role"),
      ).toBe("alert");

      // 3. 部分警告（unknownNames）は role="alert"
      await act(async () => {
        typeValue(
          mustQuery(container, '[data-testid="world-graph-import-input"]'),
          JSON.stringify({
            format: WORLD_GRAPH_PACK_FORMAT,
            version: 1,
            nodePositions: [{ title: "未知ノード", x: 100, y: 100 }],
            affiliations: [],
            relations: [],
          }),
        );
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-graph-import-submit-btn"]').click();
      });
      expect(
        mustQuery(container, '[data-testid="world-graph-exchange-feedback"]').getAttribute("role"),
      ).toBe("alert");

      // 4. 遅延 URL.revokeObjectURL + アンマウント時即時解放
      await act(async () => {
        mustQuery(container, '[data-testid="world-graph-export-download-btn"]').click();
      });
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledTimes(0);

      // 5. A -> B -> A 非同期遮断（コピー）
      const pendingCopy = createDeferred<void>();
      vi.stubGlobal("navigator", {
        clipboard: { writeText: vi.fn().mockReturnValueOnce(pendingCopy.promise) },
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-graph-export-copy-btn"]').click();
      });
      await act(async () => {
        root.render(
          createElement(WorldGraphPanel, {
            context: CONTEXT_B,
            visibleEntries: [],
            libraryEntries: [],
            castingDocument: getShotCastingState().document,
            onJumpToArticle: vi.fn(),
            onJumpToMapLocation: vi.fn(),
            onJumpToCastingCut: vi.fn(),
            onCreateEntry: vi.fn(),
          }),
        );
      });
      await act(async () => {
        root.render(
          createElement(WorldGraphPanel, {
            context: CONTEXT_A,
            visibleEntries: entries,
            libraryEntries: [],
            castingDocument: getShotCastingState().document,
            onJumpToArticle: vi.fn(),
            onJumpToMapLocation: vi.fn(),
            onJumpToCastingCut: vi.fn(),
            onCreateEntry: vi.fn(),
          }),
        );
      });
      await act(async () => {
        pendingCopy.resolve(undefined);
      });
      expect(container.querySelector('[data-testid="world-graph-exchange-feedback"]')).toBeNull();

      // アンマウント時に未実行タイマーが解除され Object URL が即解放される
      await act(async () => {
        root.unmount();
      });
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:world-graph-test-1");
      root = createRoot(container as unknown as HTMLElement);
    } finally {
      detach();
    }
  });
});

describe("両パネルの静的トークン・アクセシビリティ規約 (Issue #1062)", () => {
  it("固定色・端数フォントサイズ・裸 hover:brightness・disabled:opacity-<100・type=number・select-*-disabled を含まない", () => {
    for (const path of [CASTING_SRC_PATH, GRAPH_SRC_PATH]) {
      const src = readFileSync(path, "utf8");
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(codeOnly).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(codeOnly).not.toMatch(/rgba?\(/);
      expect(codeOnly).not.toMatch(/bg-\[#/);
      expect(codeOnly).not.toMatch(/hover:brightness-/);
      expect(codeOnly).not.toMatch(/hover:text-\[var\(--status-danger\)\]/);
      expect(codeOnly).not.toMatch(/text-\[(?:[0-9]|9\.\d+|10\.5|11\.5|12\.5|13\.5)px\]/);
      expect(codeOnly).not.toMatch(/fontSize="(?:[0-9]|9\.5|10\.5|11\.5|12\.5|13\.5)"/);
      expect(codeOnly).not.toMatch(/disabled:opacity-(?!100\b)\S+/);
      expect(codeOnly).not.toMatch(/var\(--[^)]+\)\//);
      expect(codeOnly).not.toMatch(/select-(?:bg|border|fg)-disabled/);
      expect(codeOnly).not.toMatch(/type="number"/);
      expect(codeOnly).toContain("DISABLED_BTN_CLASS");
    }
  });
});
