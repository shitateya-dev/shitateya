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
import { WorldBibleExchangeModal } from "../features/bible/WorldBibleExchangeModal";
import { WorldBibleSidebar } from "../features/bible/WorldBibleSidebar";
import {
  createWorldBibleEntry,
  type WorldBibleContext,
  type WorldBibleEntry,
  type WorldBibleKindFilter,
} from "../features/bible/worldBibleEngine";
import type { BibleImportResult } from "../features/bible/worldBibleExchangeEngine";

const REPO_ROOT = process.cwd();
const SIDEBAR_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/WorldBibleSidebar.tsx");
const MODAL_SRC_PATH = resolve(REPO_ROOT, "src/features/bible/WorldBibleExchangeModal.tsx");

// ---------------------------------------------------------------------------
// Minimal React 19 createRoot + act DOM harness (zero external deps)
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
  private _defaultValue = "";
  get defaultValue(): string {
    return this._defaultValue;
  }
  set defaultValue(v: string) {
    this._defaultValue = String(v);
    if (this.tagName === "TEXTAREA" && this.value === "") {
      this.value = this._defaultValue;
    }
  }
  checked = false;
  disabled = false;
  readOnly = false;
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
    if (k === "readonly") this.readOnly = true;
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
    if (k === "readonly") this.readOnly = false;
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

class MockWindow {
  private listeners = new Map<string, ListenerEntry[]>();
  document: TestDocument;
  Element = TestElement;
  HTMLElement = TestElement;
  HTMLIFrameElement = class HTMLIFrameElement extends TestElement {};
  Node = TestNode;
  Event = class {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  };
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
  dispatchEvent(ev: {
    type: string;
    stopImmediatePropagation?: () => void;
    defaultPrevented?: boolean;
  }): boolean {
    let stopped = false;
    const origStop = ev.stopImmediatePropagation;
    ev.stopImmediatePropagation = () => {
      stopped = true;
      origStop?.();
    };
    const list = [...(this.listeners.get(ev.type) ?? [])];
    for (const item of list) {
      if (item.capture) {
        item.fn(ev);
        if (stopped) return !ev.defaultPrevented;
      }
    }
    for (const item of list) {
      if (!item.capture) {
        item.fn(ev);
        if (stopped) return !ev.defaultPrevented;
      }
    }
    return !ev.defaultPrevented;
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
) {
  let stoppedImmediate = false;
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
      stopImmediatePropagation() {
        stoppedImmediate = true;
      },
    },
  });
  return { stoppedImmediate, stoppedProp, prevented };
}

function dispatchWindowKey(
  win: MockWindow,
  target: TestElement,
  key: string,
  options?: { isComposing?: boolean; keyCode?: number; repeat?: boolean },
) {
  let prevented = false;
  let stoppedProp = false;
  let stoppedImmediate = false;
  const ev = {
    type: "keydown",
    key,
    code: key,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target,
    isComposing: Boolean(options?.isComposing),
    keyCode: options?.keyCode ?? 0,
    repeat: Boolean(options?.repeat),
    defaultPrevented: false,
    preventDefault() {
      prevented = true;
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      stoppedProp = true;
    },
    stopImmediatePropagation() {
      stoppedImmediate = true;
    },
    nativeEvent: {
      isComposing: Boolean(options?.isComposing),
      keyCode: options?.keyCode ?? 0,
      stopImmediatePropagation() {
        stoppedImmediate = true;
      },
    },
  };
  win.dispatchEvent(ev);
  return { prevented, stoppedProp, stoppedImmediate };
}

function assertExclusiveNotifications(container: TestElement) {
  const alerts = container.querySelectorAll('[role="alert"]');
  const statuses = container.querySelectorAll('[role="status"]');
  expect(
    alerts.length > 0 && statuses.length > 0,
    `role="alert" (${alerts.length}) and role="status" (${statuses.length}) must not coexist`,
  ).toBe(false);
}

function emptyKindCounts(allCount = 0): Record<WorldBibleKindFilter, number> {
  return {
    all: allCount,
    character: 0,
    organization: 0,
    nation: 0,
    culture: 0,
    world_rule: 0,
    location: 0,
    costume: 0,
    prop: 0,
    product: 0,
    art_style: 0,
    brand_rule: 0,
    custom: 0,
  };
}

function makeSampleEntries(projectId = "proj_1126"): WorldBibleEntry[] {
  return [
    createWorldBibleEntry({
      entryId: "wb_1126_a",
      kind: "character",
      title: "主人公 アオイ",
      disambiguationTag: "本編版",
      scope: "project",
      projectId,
      summary: "海辺の街の案内人",
      rules: ["敬語を維持する"],
      details: "帽子を被っている",
      tags: ["第1章", "重要"],
    }),
    createWorldBibleEntry({
      entryId: "wb_1126_b",
      kind: "location",
      title: "潮待ちの港",
      scope: "project",
      projectId,
      summary: "夕暮れの桟橋",
      rules: [],
      details: "",
      tags: ["背景"],
    }),
  ];
}

function createFakeStudio(): StudioStateController {
  return {
    exportModalOpen: false,
    isDirty: false,
    workspace: "photo",
    activeStudioMode: "bible",
    setExportModalOpen: vi.fn(),
  } as unknown as StudioStateController;
}

describe("Issue #1126: WorldBibleSidebar + WorldBibleExchangeModal 全面 UX・安全性・視認性 QA", () => {
  let doc: TestDocument;
  let win: MockWindow;
  let container: TestElement;
  let root: Root;
  let origGlobals: Record<string, PropertyDescriptor | undefined>;
  let consoleErrors: string[];
  let origConsoleError: typeof console.error;

  beforeEach(() => {
    doc = new TestDocument();
    win = new MockWindow(doc);
    doc.defaultView = win as unknown as Record<string, unknown>;
    container = doc.createElement("div");
    doc.body.appendChild(container);

    origGlobals = {};
    for (const [k, v] of [
      ["window", win],
      ["document", doc],
      ["Element", TestElement],
      ["HTMLElement", TestElement],
      ["HTMLIFrameElement", win.HTMLIFrameElement],
      ["Node", TestNode],
      ["IS_REACT_ACT_ENVIRONMENT", true],
    ] as const) {
      origGlobals[k] = Object.getOwnPropertyDescriptor(globalThis, k);
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    }

    consoleErrors = [];
    origConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      consoleErrors.push(args.map((a) => String(a)).join(" "));
    };

    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    // Ensure no leftover Escape handlers leak across tests
    while (invokeTopModalEscapeHandler()) {
      // drain
    }
    vi.useRealTimers();
    console.error = origConsoleError;
    for (const [k, desc] of Object.entries(origGlobals)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete (globalThis as Record<string, unknown>)[k];
    }
    expect(consoleErrors.filter((e) => e.toLowerCase().includes("not wrapped in act"))).toEqual([]);
    expect(consoleErrors.filter((e) => e.toLowerCase().includes("same key"))).toEqual([]);
  });

  it("シナリオ 1: サイドバー検索欄（200/201文字・制御文字・複合通知・空白・外部空化・capture Escape・IME）と一括タグ・排他通知・重複キー非再マウント・非ホバー区別", async () => {
    const entries = makeSampleEntries();
    const context: WorldBibleContext = {
      projectId: "proj_1126",
      projectTitle: "単発検証",
      seriesId: null,
      seriesTitle: null,
    };

    const bulkAddSpy = vi.fn();
    const bulkRemoveSpy = vi.fn();
    const bulkScopeSpy = vi.fn();
    let currentSearch = "";
    let currentSelectedIds: string[] = [entries[0].entryId];
    let onlyMissing = false;
    let rerender!: () => Promise<void>;

    const renderSidebar = async (extra?: {
      filteredEntries?: readonly WorldBibleEntry[];
      availableTags?: readonly { readonly tag: string; readonly count: number }[];
    }) => {
      await act(async () => {
        root.render(
          createElement(WorldBibleSidebar, {
            context,
            allVisibleEntries: entries,
            filteredEntries: extra?.filteredEntries ?? entries,
            selectedEntryId: entries[0].entryId,
            duplicateTitleKeys: new Set<string>(),
            kindCounts: { ...emptyKindCounts(entries.length), character: 1, location: 1 },
            missingEntryCount: 1,
            scopeFilter: "all",
            kindFilter: "all",
            availableTags: extra?.availableTags ?? [
              { tag: "第1章", count: 1 },
              { tag: "背景", count: 1 },
            ],
            selectedEntryIds: currentSelectedIds,
            searchText: currentSearch,
            onlyWithMissingSamples: onlyMissing,
            libraryEntries: [],
            onSelectEntry: () => {},
            onChangeScopeFilter: () => {},
            onChangeKindFilter: () => {},
            onChangeTagFilter: () => {},
            onToggleEntrySelection: () => {},
            onSelectAllVisible: () => {},
            onClearSelection: () => {},
            onBulkSetScope: bulkScopeSpy,
            onBulkAddTag: bulkAddSpy,
            onBulkRemoveTag: bulkRemoveSpy,
            onChangeSearchText: (text) => {
              currentSearch = text;
            },
            onToggleOnlyMissing: () => {
              onlyMissing = !onlyMissing;
            },
            onClearFilters: () => {
              currentSearch = "";
            },
            onCreateEntry: () => {},
          }),
        );
      });
    };
    rerender = () => renderSidebar();

    await renderSidebar();

    // 1. maxLength 非設定（貼り付けの無言切り詰め防止）
    const searchInput = mustQuery(container, '[data-testid="world-bible-search-input"]');
    expect(searchInput.getAttribute("maxlength")).toBeNull();
    const bulkTagInput = mustQuery(container, '[data-testid="world-bible-bulk-tag-input"]');
    expect(bulkTagInput.getAttribute("maxlength")).toBeNull();

    // 2. 200文字ちょうどは受理・通知なし
    await act(async () => {
      typeValue(searchInput, "あ".repeat(200));
    });
    await rerender();
    expect(currentSearch).toHaveLength(200);
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // 3. 201文字は 200文字へ切り詰めて role="alert"
    await act(async () => {
      typeValue(searchInput, "い".repeat(201));
    });
    await rerender();
    expect(currentSearch).toHaveLength(200);
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("200");
    assertExclusiveNotifications(container);

    // 4. 制御文字＋上限超過は単一 role="alert" に両方を含む
    await act(async () => {
      typeValue(searchInput, `${"う".repeat(201)}\u0007`);
    });
    await rerender();
    expect(currentSearch).toHaveLength(200);
    const comboAlert = mustQuery(container, '[role="alert"]').textContent;
    expect(comboAlert).toContain("制御文字");
    expect(comboAlert).toContain("200");
    assertExclusiveNotifications(container);

    // 5. 制御文字のみ除去時は role="alert" で通知
    await act(async () => {
      typeValue(searchInput, "アオイ\u0000テスト");
    });
    await rerender();
    expect(currentSearch).toBe("アオイテスト");
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("制御文字");

    // 5b. 非空の検索語を制御文字のみへ置き換えて "" になっても警告が消えない（bug #3 回帰）
    currentSearch = "アオイ";
    await rerender();
    await act(async () => {
      typeValue(searchInput, "\u0007");
    });
    await rerender();
    expect(currentSearch).toBe("");
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("制御文字");

    // 5c. 検索クリアボタン・通知閉じるボタン
    await act(async () => {
      mustQuery(container, '[aria-label="通知を閉じる"]').click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    currentSearch = "港";
    await rerender();
    await act(async () => {
      mustQuery(container, '[aria-label="検索語をクリア"]').click();
    });
    await rerender();
    expect(currentSearch).toBe("");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // 6. 空白のみは role="status"（aria-invalid は付けない）
    await act(async () => {
      typeValue(searchInput, "   ");
    });
    await rerender();
    expect(mustQuery(container, '[role="status"]').textContent).toContain("空白");
    expect(searchInput.getAttribute("aria-invalid")).not.toBe("true");
    assertExclusiveNotifications(container);

    // 7. 外部からの searchText = "" 化で検索通知が自動消去される
    currentSearch = "";
    await rerender();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // 8. window capture phase Escape（IME/repeat 抑止・空時委譲・非空時遮断）
    currentSearch = "アオイ";
    await rerender();
    searchInput.focus();
    const downstreamCapture = vi.fn();
    win.addEventListener("keydown", downstreamCapture, true);
    try {
      // IME composing -> クリアしない
      dispatchWindowKey(win, searchInput, "Escape", { isComposing: true });
      await rerender();
      expect(currentSearch).toBe("アオイ");

      dispatchWindowKey(win, searchInput, "Escape", { keyCode: 229 });
      await rerender();
      expect(currentSearch).toBe("アオイ");

      // repeat -> クリアしない
      dispatchWindowKey(win, searchInput, "Escape", { repeat: true });
      await rerender();
      expect(currentSearch).toBe("アオイ");

      // 通常の Escape -> クリア＋後続 capture ハンドラ抑止
      downstreamCapture.mockClear();
      let escRes!: ReturnType<typeof dispatchWindowKey>;
      await act(async () => {
        escRes = dispatchWindowKey(win, searchInput, "Escape");
      });
      await rerender();
      expect(currentSearch).toBe("");
      expect(escRes.stoppedImmediate).toBe(true);
      expect(downstreamCapture).not.toHaveBeenCalled();

      // 空時の Escape -> 遮断せず委譲
      downstreamCapture.mockClear();
      let emptyEsc!: ReturnType<typeof dispatchWindowKey>;
      await act(async () => {
        emptyEsc = dispatchWindowKey(win, searchInput, "Escape");
      });
      expect(emptyEsc.stoppedImmediate).toBe(false);
      expect(downstreamCapture).toHaveBeenCalledTimes(1);
    } finally {
      win.removeEventListener("keydown", downstreamCapture, true);
    }

    // 9. 一括タグ：空・空白・制御文字・25文字超過で role="alert"、下書き保持、コールバック不発
    const addTagBtn = mustQuery(container, '[data-testid="world-bible-bulk-tag-add-btn"]');
    const removeTagBtn = mustQuery(container, '[data-testid="world-bible-bulk-tag-remove-btn"]');

    await act(async () => {
      addTagBtn.click();
    });
    expect(bulkAddSpy).not.toHaveBeenCalled();
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("タグ");
    assertExclusiveNotifications(container);

    await act(async () => {
      typeValue(bulkTagInput, "た".repeat(25));
    });
    await act(async () => {
      pressKey(bulkTagInput, "Enter");
    });
    expect(bulkAddSpy).not.toHaveBeenCalled();
    expect(bulkTagInput.value).toBe("た".repeat(25));
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("24");

    // IME 中 Enter は誤発火しない
    await act(async () => {
      typeValue(bulkTagInput, "重要");
    });
    await act(async () => {
      pressKey(bulkTagInput, "Enter", { isComposing: true });
    });
    expect(bulkAddSpy).not.toHaveBeenCalled();

    // 制御文字入りで削除クリック -> 拒否
    await act(async () => {
      typeValue(bulkTagInput, "悪\u0007意");
    });
    await act(async () => {
      removeTagBtn.click();
    });
    expect(bulkRemoveSpy).not.toHaveBeenCalled();
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("制御文字");

    // 空白のみタグ拒否＋下書き保持＋コールバック不発
    await act(async () => {
      typeValue(bulkTagInput, "   ");
    });
    await act(async () => {
      addTagBtn.click();
    });
    expect(bulkAddSpy).not.toHaveBeenCalled();
    expect(bulkTagInput.value).toBe("   ");
    expect(mustQuery(container, '[role="alert"]').textContent).toContain("タグ");

    // bulkTagInput capture Escape（IME/repeat 抑止・非空クリア＆抑止・空時委譲）
    bulkTagInput.focus();
    const bulkDownstream = vi.fn();
    win.addEventListener("keydown", bulkDownstream, true);
    try {
      dispatchWindowKey(win, bulkTagInput, "Escape", { isComposing: true });
      expect(bulkTagInput.value).toBe("   ");
      dispatchWindowKey(win, bulkTagInput, "Escape", { keyCode: 229 });
      expect(bulkTagInput.value).toBe("   ");
      dispatchWindowKey(win, bulkTagInput, "Escape", { repeat: true });
      expect(bulkTagInput.value).toBe("   ");

      bulkDownstream.mockClear();
      let tagEsc!: ReturnType<typeof dispatchWindowKey>;
      await act(async () => {
        tagEsc = dispatchWindowKey(win, bulkTagInput, "Escape");
      });
      expect(tagEsc.stoppedImmediate).toBe(true);
      expect(bulkDownstream).not.toHaveBeenCalled();
      expect(bulkTagInput.value).toBe("");

      bulkDownstream.mockClear();
      let emptyTagEsc!: ReturnType<typeof dispatchWindowKey>;
      await act(async () => {
        emptyTagEsc = dispatchWindowKey(win, bulkTagInput, "Escape");
      });
      expect(emptyTagEsc.stoppedImmediate).toBe(false);
      expect(bulkDownstream).toHaveBeenCalledTimes(1);
    } finally {
      win.removeEventListener("keydown", bulkDownstream, true);
    }

    // 正常一括追加・削除（コールバック発火・下書きクリア・role="status" 排他）
    await act(async () => {
      typeValue(bulkTagInput, "採用");
    });
    await act(async () => {
      addTagBtn.click();
    });
    expect(bulkAddSpy).toHaveBeenCalledWith(currentSelectedIds, "採用");
    expect(bulkTagInput.value).toBe("");
    expect(mustQuery(container, '[role="status"]').textContent).toContain("採用");
    assertExclusiveNotifications(container);

    await act(async () => {
      typeValue(bulkTagInput, "不要");
    });
    await act(async () => {
      removeTagBtn.click();
    });
    expect(bulkRemoveSpy).toHaveBeenCalledWith(currentSelectedIds, "不要");
    expect(bulkTagInput.value).toBe("");
    expect(mustQuery(container, '[role="status"]').textContent).toContain("不要");
    assertExclusiveNotifications(container);

    // selectedEntryIds が空になったら bulkTag 由来通知が消去される
    currentSelectedIds = [];
    await rerender();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // 10. 単発作品のシリーズ共通切替ボタンは disabled・予約 border・理由 title
    currentSelectedIds = [entries[0].entryId];
    await rerender();
    const bulkSeriesBtn = mustQuery(container, '[data-testid="world-bible-bulk-scope-series-btn"]');
    expect(bulkSeriesBtn.disabled).toBe(true);
    expect(bulkSeriesBtn.className).toContain("border");
    expect(bulkSeriesBtn.className).toContain("disabled:border-[var(--select-border-disabled)]");
    expect(bulkSeriesBtn.getAttribute("title")).toBeTruthy();
    await act(async () => {
      bulkSeriesBtn.click();
    });
    expect(bulkScopeSpy).not.toHaveBeenCalled();

    // 11. 見本未検出チップのオン/オフが非ホバー基底クラスで区別可能
    const missingOffBtn = mustQuery(container, '[data-testid="world-bible-missing-filter-btn"]');
    const stripHover = (cls: string) =>
      cls
        .split(/\s+/)
        .filter((t) => t && !t.startsWith("hover:"))
        .sort()
        .join(" ");
    const offBase = stripHover(missingOffBtn.className);
    onlyMissing = true;
    await rerender();
    const missingOnBtn = mustQuery(container, '[data-testid="world-bible-missing-filter-btn"]');
    expect(stripHover(missingOnBtn.className)).not.toBe(offBase);

    // 12. 重複 entryId / 重複 availableTags でも React 重複キー警告 0 件 ＆ 一意先頭要素は非再マウント
    await renderSidebar({
      filteredEntries: [entries[0], entries[1]],
      availableTags: [
        { tag: "第1章", count: 1 },
        { tag: "背景", count: 1 },
      ],
    });
    const firstItemBefore = mustQuery(
      container,
      `[data-testid="world-bible-entry-item-${entries[0].entryId}"]`,
    );
    await renderSidebar({
      filteredEntries: [entries[0], entries[0], entries[1]],
      availableTags: [
        { tag: "第1章", count: 1 },
        { tag: "第1章", count: 2 },
        { tag: "背景", count: 1 },
      ],
    });
    const firstItemAfter = mustQuery(
      container,
      `[data-testid="world-bible-entry-item-${entries[0].entryId}"]`,
    );
    expect(firstItemAfter).toBe(firstItemBefore);
  });

  it("シナリオ 2: 入出力モーダルの LIFO Escape・busy 中貫通防止・背景クリック厳密ガード・open:false とアンマウント清掃分離", async () => {
    vi.useFakeTimers();
    const entries = makeSampleEntries();
    const lowerEscape = vi.fn();
    const unregisterLower = registerModalEscapeHandler(lowerEscape);
    const onClose = vi.fn();

    let resolveCopy!: () => void;
    let rejectCopy!: (err: unknown) => void;
    let copyCall = 0;
    const writeText = vi.fn(() => {
      copyCall += 1;
      if (copyCall === 1) {
        return new Promise<void>((res) => {
          resolveCopy = res;
        });
      }
      return new Promise<void>((_res, rej) => {
        rejectCopy = rej;
      });
    });
    const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:test-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    try {
      const renderModal = async (open: boolean) => {
        await act(async () => {
          root.render(
            createElement(WorldBibleExchangeModal, {
              open,
              allEntries: entries,
              filteredEntries: entries,
              documentTitle: "検証仕様書",
              onClose,
              onImportJson: () => ({
                ok: true,
                entries,
                addedCount: 1,
                updatedCount: 0,
                skippedCount: 0,
                invalidCount: 0,
              }),
            }),
          );
        });
      };

      await renderModal(true);

      // dialog a11y
      const dialog = mustQuery(container, '[role="dialog"]');
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      const labelledBy = dialog.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      expect(mustQuery(container, `#${labelledBy}`).textContent).toContain("設定資料の入出力");

      // IME 中 Escape では閉じない
      const studio = createFakeStudio();
      handleStudioPriorityShortcutKeyDown(
        {
          key: "Escape",
          code: "Escape",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          isComposing: true,
          target: dialog as unknown as EventTarget,
          preventDefault() {},
        },
        studio,
      );
      expect(onClose).not.toHaveBeenCalled();

      // コピー開始（busy 状態）-> Escape 押下してもモーダルも下位ハンドラも呼ばれない（貫通防止）
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-md-btn"]').click();
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
      });
      expect(writeText).toHaveBeenCalledTimes(1);

      const textarea = mustQuery(container, '[data-testid="world-bible-import-textarea"]');
      handleStudioPriorityShortcutKeyDown(
        {
          key: "Escape",
          code: "Escape",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: textarea as unknown as EventTarget,
          preventDefault() {},
        },
        studio,
      );
      expect(onClose).not.toHaveBeenCalled();
      expect(lowerEscape).not.toHaveBeenCalled();

      // 連打しても writeText は二重実行されない
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
      });
      expect(writeText).toHaveBeenCalledTimes(1);

      // busy 中は背景 mousedown/mouseup でも閉じない
      const busyModalEl = mustQuery(container, '[data-testid="world-bible-exchange-modal"]');
      await act(async () => {
        fireReactProp(busyModalEl, "onMouseDown", {
          button: 0,
          target: busyModalEl,
          currentTarget: busyModalEl,
        });
        fireReactProp(busyModalEl, "onMouseUp", {
          button: 0,
          target: busyModalEl,
          currentTarget: busyModalEl,
        });
      });
      expect(onClose).not.toHaveBeenCalled();

      // importText 入力済みで保存後にモーダルを閉じても保留中 Blob URL は即座には revoke されない
      await act(async () => {
        typeValue(textarea, '{"entries":[{"kind":"character","title":"下書き保持"}]}');
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-save-btn"]').click();
      });
      expect(createdUrls).toHaveLength(1);
      expect(revokedUrls).toHaveLength(0);

      // 同一 root のまま open: true -> false -> true（常時マウント再オープン）:
      // 遅延 resolve は非汚染、exportText クリア、importText 保持、コピー非ロック・非「コピー済み」、Escape 再登録
      await renderModal(false);
      expect(revokedUrls).toHaveLength(0);
      await act(async () => {
        resolveCopy();
        await Promise.resolve();
      });

      await renderModal(true);
      expect(mustQuery(container, '[data-testid="world-bible-export-preview"]').value).toBe("");
      expect(mustQuery(container, '[data-testid="world-bible-import-textarea"]').value).toBe(
        '{"entries":[{"kind":"character","title":"下書き保持"}]}',
      );
      expect(container.querySelector('[role="status"]')).toBeNull();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      const reopenedCopyBtn = mustQuery(container, '[data-testid="world-bible-export-copy-btn"]');
      expect(reopenedCopyBtn.disabled).toBe(false);
      expect(reopenedCopyBtn.textContent).toBe("コピー");

      // 遅延 reject 経路も同一 root の再オープンを汚染しない
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-md-btn"]').click();
      });
      await act(async () => {
        reopenedCopyBtn.click();
      });
      await renderModal(false);
      await act(async () => {
        rejectCopy(new Error("late failure"));
        await Promise.resolve();
      });
      await renderModal(true);
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').disabled).toBe(
        false,
      );

      // <select> フォーカス中 Escape はモーダルを閉じない
      const policySelect = mustQuery(container, '[data-testid="world-bible-import-policy-select"]');
      handleStudioPriorityShortcutKeyDown(
        {
          key: "Escape",
          code: "Escape",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: policySelect as unknown as EventTarget,
          preventDefault() {},
        },
        studio,
      );
      expect(onClose).not.toHaveBeenCalled();

      // 非空 importText / exportText を保持したまま背景ガード＆window blur 検証
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-md-btn"]').click();
      });
      onClose.mockClear();
      const modal2 = mustQuery(container, '[data-testid="world-bible-exchange-modal"]');
      const card2 = modal2.children[0];

      // カードから背景へのドラッグ離し -> 閉じない
      await act(async () => {
        fireReactProp(modal2, "onMouseDown", {
          button: 0,
          target: card2,
          currentTarget: modal2,
        });
        fireReactProp(modal2, "onMouseUp", {
          button: 0,
          target: modal2,
          currentTarget: modal2,
        });
      });
      expect(onClose).not.toHaveBeenCalled();

      // 右クリック -> 閉じない
      await act(async () => {
        fireReactProp(modal2, "onMouseDown", {
          button: 2,
          target: modal2,
          currentTarget: modal2,
        });
        fireReactProp(modal2, "onMouseUp", {
          button: 2,
          target: modal2,
          currentTarget: modal2,
        });
      });
      expect(onClose).not.toHaveBeenCalled();

      // 背景 mousedown -> pointercancel -> 背景 mouseup -> 閉じない
      await act(async () => {
        fireReactProp(modal2, "onMouseDown", {
          button: 0,
          target: modal2,
          currentTarget: modal2,
        });
        win.dispatchEvent({ type: "pointercancel" });
        fireReactProp(modal2, "onMouseUp", {
          button: 0,
          target: modal2,
          currentTarget: modal2,
        });
      });
      expect(onClose).not.toHaveBeenCalled();

      // 背景 mousedown -> window blur -> 背景 mouseup -> 閉じない（フラグのみリセット・非空入力保持）
      await act(async () => {
        fireReactProp(modal2, "onMouseDown", {
          button: 0,
          target: modal2,
          currentTarget: modal2,
        });
        win.dispatchEvent({ type: "blur" });
        fireReactProp(modal2, "onMouseUp", {
          button: 0,
          target: modal2,
          currentTarget: modal2,
        });
      });
      expect(onClose).not.toHaveBeenCalled();
      expect(mustQuery(container, '[data-testid="world-bible-import-textarea"]').value).toBe(
        '{"entries":[{"kind":"character","title":"下書き保持"}]}',
      );
      expect(mustQuery(container, '[data-testid="world-bible-export-preview"]').value).toContain(
        "主人公 アオイ",
      );

      // 正規の背景左クリック -> 閉じる
      await act(async () => {
        fireReactProp(modal2, "onMouseDown", {
          button: 0,
          target: modal2,
          currentTarget: modal2,
        });
        fireReactProp(modal2, "onMouseUp", {
          button: 0,
          target: modal2,
          currentTarget: modal2,
        });
      });
      expect(onClose).toHaveBeenCalledTimes(1);

      // 非 busy 時 Escape は LIFO 最上位のみ呼ぶ（下位ハンドラは不発）
      onClose.mockClear();
      lowerEscape.mockClear();
      handleStudioPriorityShortcutKeyDown(
        {
          key: "Escape",
          code: "Escape",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          target: mustQuery(
            container,
            '[data-testid="world-bible-import-textarea"]',
          ) as unknown as EventTarget,
          preventDefault() {},
        },
        studio,
      );
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(lowerEscape).not.toHaveBeenCalled();

      await renderModal(false);
      // アンマウントで保留中 Blob URL が 1 回だけ即時解放される（二重 revoke なし）
      await act(async () => {
        root.unmount();
      });
      expect(revokedUrls).toEqual([createdUrls[0]]);
      vi.advanceTimersByTime(2000);
      expect(revokedUrls).toEqual([createdUrls[0]]);
      root = createRoot(container as unknown as Element);
    } finally {
      unregisterLower();
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      if (origClipboard) Object.defineProperty(globalThis.navigator, "clipboard", origClipboard);
      else delete (globalThis.navigator as unknown as Record<string, unknown>).clipboard;
    }
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });

  it("シナリオ 3 & 4: 範囲切替プレビュー消去・クリップボード不可/拒否の role=alert・5MB UTF-8 境界・CRLF 許可・FileReader 異常系・排他通知", async () => {
    const entries = makeSampleEntries();
    const onImportJson = vi.fn(
      (): BibleImportResult => ({
        ok: true,
        entries,
        addedCount: 0,
        updatedCount: 0,
        skippedCount: 1,
        invalidCount: 0,
      }),
    );

    const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
    const origFileReader = globalThis.FileReader;

    try {
      await act(async () => {
        root.render(
          createElement(WorldBibleExchangeModal, {
            open: true,
            allEntries: entries,
            filteredEntries: [entries[0]],
            documentTitle: "検証仕様書",
            onClose: () => {},
            onImportJson,
          }),
        );
      });

      // 0. プレビュー未生成時のコピー・保存は role="alert"
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
      });
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("先に書き出し");
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-save-btn"]').click();
      });
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("先に書き出し");

      // 1. 同一範囲再押下でプレビュー維持、別範囲切替で消去＋role="status"
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-md-btn"]').click();
      });
      const preview = mustQuery(container, '[data-testid="world-bible-export-preview"]');
      expect(preview.value).toContain("主人公 アオイ");
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-scope-filtered"]').click();
      });
      expect(preview.value).toContain("主人公 アオイ");

      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-scope-all"]').click();
      });
      expect(preview.value).toBe("");
      expect(mustQuery(container, '[role="status"]').textContent).toContain("範囲");
      assertExclusiveNotifications(container);

      // 2. clipboard 未定義時は role="alert"（成功色で隠さない）
      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: undefined,
        configurable: true,
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-json-btn"]').click();
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
      });
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("コピー");
      expect(container.querySelector('[role="status"]')).toBeNull();

      // 3. writeText が関数でない環境・reject 時の双方で role="alert"
      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: { writeText: "not-a-function" },
        configurable: true,
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
      });
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("コピー");

      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
        configurable: true,
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
      });
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("コピー");
      assertExclusiveNotifications(container);

      // 3b. コピー成功後 2000ms 自動リセットと、再コピー時の旧タイマー清掃（早消し防止）
      vi.useFakeTimers();
      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
        configurable: true,
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
        await Promise.resolve();
      });
      expect(mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').textContent).toBe(
        "コピー済み",
      );
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      await act(async () => {
        mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').click();
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      expect(mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').textContent).toBe(
        "コピー済み",
      );
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      expect(mustQuery(container, '[data-testid="world-bible-export-copy-btn"]').textContent).toBe(
        "コピー",
      );
      vi.useRealTimers();

      // 3c. 保存処理: 通常時 anchor body 追加と除去、createObjectURL 失敗、click 失敗時の即時 revokeObjectURL
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      const origAnchorHook = doc.onAnchorCreated;
      const revokedLog: string[] = [];
      let bodyChildDuringClick = false;
      let throwOnClick = false;
      try {
        URL.createObjectURL = vi.fn(() => "blob:ok-1");
        URL.revokeObjectURL = vi.fn((u: string) => {
          revokedLog.push(u);
        });
        doc.onAnchorCreated = (el) => {
          el.onAnchorClick = () => {
            bodyChildDuringClick = doc.body.contains(el);
            if (throwOnClick) throw new Error("click fail");
          };
        };
        await act(async () => {
          mustQuery(container, '[data-testid="world-bible-export-save-btn"]').click();
        });
        expect(bodyChildDuringClick).toBe(true);
        expect(doc.body.querySelectorAll("a")).toHaveLength(0);

        throwOnClick = true;
        await act(async () => {
          mustQuery(container, '[data-testid="world-bible-export-save-btn"]').click();
        });
        expect(revokedLog).toContain("blob:ok-1");
        expect(doc.body.querySelectorAll("a")).toHaveLength(0);
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("保存に失敗");

        URL.createObjectURL = vi.fn(() => {
          throw new Error("boom");
        });
        await act(async () => {
          mustQuery(container, '[data-testid="world-bible-export-save-btn"]').click();
        });
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("保存に失敗");
      } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
        doc.onAnchorCreated = origAnchorHook;
      }

      // 4. テキスト直接取り込み: 制御文字拒否・CRLF 許可・5,242,880/5,242,881 UTF-8 境界・全件スキップ role="alert"
      const importArea = mustQuery(container, '[data-testid="world-bible-import-textarea"]');
      const runImportBtn = mustQuery(container, '[data-testid="world-bible-import-run-btn"]');

      // 制御文字（\x07）は拒否＋aria-invalid
      await act(async () => {
        typeValue(importArea, '{"entries":[{"title":"bad\u0007"}]}');
      });
      await act(async () => {
        runImportBtn.click();
      });
      expect(onImportJson).not.toHaveBeenCalled();
      expect(importArea.getAttribute("aria-invalid")).toBe("true");
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("制御文字");

      // CRLF（\r\n）＋タブは許可される
      await act(async () => {
        typeValue(importArea, '{\r\n\t"entries": [{"kind": "character", "title": "A"}]\r\n}');
      });
      await act(async () => {
        runImportBtn.click();
      });
      expect(onImportJson).toHaveBeenCalledTimes(1);
      // 全件スキップ（追加0・更新0・ok:true）は role="alert" だが構文エラーではないため aria-invalid 解除
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("スキップ 1 件");
      expect(importArea.getAttribute("aria-invalid")).not.toBe("true");

      // 日本語マルチバイトで UTF-8 バイト長だけ 5,242,881 バイト超え -> 拒否
      const prefix = '{"entries":[{"kind":"character","title":"';
      const suffix = '"}]}';
      const overhead = new TextEncoder().encode(prefix + suffix).length;
      const targetMultibyte = Math.floor((5 * 1024 * 1024 + 1 - overhead) / 3) + 1;
      const tooBig = `${prefix}${"あ".repeat(targetMultibyte)}${suffix}`;
      expect(tooBig.length).toBeLessThan(5 * 1024 * 1024);
      expect(new TextEncoder().encode(tooBig).length).toBeGreaterThan(5 * 1024 * 1024);
      onImportJson.mockClear();
      await act(async () => {
        typeValue(importArea, tooBig);
      });
      await act(async () => {
        runImportBtn.click();
      });
      expect(onImportJson).not.toHaveBeenCalled();
      expect(importArea.getAttribute("aria-invalid")).toBe("true");
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("5 MB");

      // ちょうど 5,242,880 バイトは通過
      const exactPad = 5 * 1024 * 1024 - overhead;
      const exactJson = `${prefix}${"a".repeat(exactPad)}${suffix}`;
      expect(new TextEncoder().encode(exactJson).length).toBe(5 * 1024 * 1024);
      await act(async () => {
        typeValue(importArea, exactJson);
      });
      await act(async () => {
        runImportBtn.click();
      });
      expect(onImportJson).toHaveBeenCalledTimes(1);

      // 5. ファイル読込: キャンセル無操作・0バイト拒否・5MB超拒否・FileReader フォールバック＆正常読込
      const fileInput = mustQuery(container, '[data-testid="world-bible-import-file-input"]');

      // 正常にテキストを入れておく
      await act(async () => {
        typeValue(importArea, '{"entries":[{"title":"KEEP"}]}');
      });

      // キャンセル（files 空）は旧テキストを保持
      fileInput.files = [];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
      });
      expect(importArea.value).toBe('{"entries":[{"title":"KEEP"}]}');

      // 0 バイトファイルは拒否＆旧テキスト消去
      fileInput.files = [{ name: "empty.json", size: 0 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
      });
      expect(importArea.value).toBe("");
      expect(importArea.getAttribute("aria-invalid")).toBe("true");
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("空");

      // FileReader フォールバック成功（file.text 未定義）
      class FakeFileReader {
        result: unknown = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsText() {
          this.result = '{"entries":[{"kind":"character","title":"読込済"}]}';
          this.onload?.();
        }
      }
      globalThis.FileReader = FakeFileReader as unknown as typeof FileReader;
      fileInput.files = [{ name: "valid.json", size: 48 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
        await Promise.resolve();
      });
      expect(importArea.value).toContain("読込済");
      expect(importArea.getAttribute("aria-invalid")).not.toBe("true");
      expect(mustQuery(container, '[role="status"]').textContent).toContain("取り込");
      expect(fileInput.value).toBe(""); // 同一ファイル再選択用リセット

      // 破損 JSON ファイルは旧テキストを消去して role="alert"
      class BrokenJsonReader {
        result: unknown = "{broken";
        onload: (() => void) | null = null;
        readAsText() {
          this.onload?.();
        }
      }
      globalThis.FileReader = BrokenJsonReader as unknown as typeof FileReader;
      fileInput.files = [{ name: "broken.json", size: 7 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
        await Promise.resolve();
      });
      expect(importArea.value).toBe("");
      expect(importArea.getAttribute("aria-invalid")).toBe("true");
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("JSON");

      // 5b. 5,242,881 バイト超ファイル事前拒否・FileReader onerror / onabort / 非文字列 result
      await act(async () => {
        typeValue(importArea, '{"entries":[{"title":"OLD"}]}');
      });
      fileInput.files = [{ name: "huge.json", size: 5 * 1024 * 1024 + 1 }];
      await act(async () => {
        fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
        await Promise.resolve();
      });
      expect(importArea.value).toBe("");
      expect(importArea.getAttribute("aria-invalid")).toBe("true");
      expect(mustQuery(container, '[role="alert"]').textContent).toContain("5 MB");

      for (const mode of ["error", "abort", "nonstring"] as const) {
        await act(async () => {
          typeValue(importArea, '{"entries":[{"title":"OLD"}]}');
        });
        class FailingReader {
          result: unknown = new ArrayBuffer(4);
          onload: (() => void) | null = null;
          onerror: (() => void) | null = null;
          onabort: (() => void) | null = null;
          readAsText() {
            if (mode === "error") this.onerror?.();
            else if (mode === "abort") this.onabort?.();
            else this.onload?.();
          }
        }
        globalThis.FileReader = FailingReader as unknown as typeof FileReader;
        fileInput.files = [{ name: `${mode}.json`, size: 12 }];
        await act(async () => {
          fireReactProp(fileInput, "onChange", { currentTarget: fileInput, target: fileInput });
          await Promise.resolve();
        });
        expect(importArea.value).toBe("");
        expect(importArea.getAttribute("aria-invalid")).toBe("true");
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("読み込");
      }

      // 5c. ファイル読込中 busy ロック（ボタン disabled・textarea readOnly・Escape 遮断・閉鎖後遅延解決の非汚染）
      let finishFileRead!: (text: string) => void;
      const lowerDuringRead = vi.fn();
      const onCloseDuringRead = vi.fn();
      const renderWithClose = async (open: boolean, entryList: readonly WorldBibleEntry[]) => {
        await act(async () => {
          root.render(
            createElement(WorldBibleExchangeModal, {
              open,
              allEntries: entryList,
              filteredEntries: entryList,
              documentTitle: "検証仕様書",
              onClose: onCloseDuringRead,
              onImportJson,
            }),
          );
        });
      };
      // Register lower Escape handler BEFORE opening the modal so LIFO order is [lower, modal]
      await renderWithClose(false, entries);
      const unregLowerRead = registerModalEscapeHandler(lowerDuringRead);
      try {
        await renderWithClose(true, entries);
        const fInput = mustQuery(container, '[data-testid="world-bible-import-file-input"]');
        fInput.files = [
          {
            name: "slow.json",
            size: 32,
            text: () =>
              new Promise<string>((res) => {
                finishFileRead = res;
              }),
          },
        ];
        await act(async () => {
          fireReactProp(fInput, "onChange", { currentTarget: fInput, target: fInput });
        });
        expect(mustQuery(container, '[data-testid="world-bible-import-file-btn"]').disabled).toBe(
          true,
        );
        expect(mustQuery(container, '[data-testid="world-bible-import-run-btn"]').disabled).toBe(
          true,
        );
        expect(mustQuery(container, '[data-testid="world-bible-import-textarea"]').readOnly).toBe(
          true,
        );
        handleStudioPriorityShortcutKeyDown(
          {
            key: "Escape",
            code: "Escape",
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            target: mustQuery(
              container,
              '[data-testid="world-bible-import-textarea"]',
            ) as unknown as EventTarget,
            preventDefault() {},
          },
          createFakeStudio(),
        );
        expect(onCloseDuringRead).not.toHaveBeenCalled();
        expect(lowerDuringRead).not.toHaveBeenCalled();

        await renderWithClose(false, entries);
        await act(async () => {
          finishFileRead('{"entries":[{"kind":"character","title":"遅延汚染"}]}');
          await Promise.resolve();
        });
        await renderWithClose(true, entries);
        expect(mustQuery(container, '[data-testid="world-bible-import-textarea"]').value).toBe("");
        expect(mustQuery(container, '[data-testid="world-bible-import-file-btn"]').disabled).toBe(
          false,
        );

        // 5d. 空/空白直接取込・不正ルート構造・onImportJson 例外・result.ok===false・正常追加成功・0件書き出し警告
        const area2 = mustQuery(container, '[data-testid="world-bible-import-textarea"]');
        const run2 = mustQuery(container, '[data-testid="world-bible-import-run-btn"]');

        await act(async () => {
          typeValue(area2, "   ");
        });
        await act(async () => {
          run2.click();
        });
        expect(area2.getAttribute("aria-invalid")).toBe("true");
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("空");

        await act(async () => {
          typeValue(area2, '{"foo": 1}');
        });
        await act(async () => {
          run2.click();
        });
        expect(area2.getAttribute("aria-invalid")).toBe("true");
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("entries");

        onImportJson.mockImplementationOnce(() => {
          throw new Error("boom");
        });
        await act(async () => {
          typeValue(area2, '{"entries":[{"kind":"character","title":"A"}]}');
        });
        await act(async () => {
          run2.click();
        });
        expect(area2.getAttribute("aria-invalid")).toBe("true");
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("エラー");

        onImportJson.mockReturnValueOnce({
          ok: false,
          entries,
          addedCount: 0,
          updatedCount: 0,
          skippedCount: 0,
          invalidCount: 1,
          error: "検証失敗",
        });
        await act(async () => {
          run2.click();
        });
        expect(area2.getAttribute("aria-invalid")).toBe("true");
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("検証失敗");

        onImportJson.mockReturnValueOnce({
          ok: true,
          entries,
          addedCount: 2,
          updatedCount: 0,
          skippedCount: 0,
          invalidCount: 0,
        });
        await act(async () => {
          run2.click();
        });
        expect(area2.getAttribute("aria-invalid")).not.toBe("true");
        expect(mustQuery(container, '[role="status"]').textContent).toContain("追加 2 件");
        assertExclusiveNotifications(container);

        // 0 件書き出しは role="alert"
        await renderWithClose(true, []);
        await act(async () => {
          mustQuery(container, '[data-testid="world-bible-export-md-btn"]').click();
        });
        expect(mustQuery(container, '[role="alert"]').textContent).toContain("ありません");
      } finally {
        unregLowerRead();
      }
    } finally {
      globalThis.FileReader = origFileReader;
      if (origClipboard) Object.defineProperty(globalThis.navigator, "clipboard", origClipboard);
      else delete (globalThis.navigator as unknown as Record<string, unknown>).clipboard;
    }
  });

  it("シナリオ 5: 両ファイルの静的スタイル・トークン・予約枠線・端数フォント禁止検査", () => {
    const violations: string[] = [];
    const files = [
      ["WorldBibleSidebar.tsx", SIDEBAR_SRC_PATH],
      ["WorldBibleExchangeModal.tsx", MODAL_SRC_PATH],
    ] as const;

    for (const [label, filePath] of files) {
      const src = readFileSync(filePath, "utf8");
      const lines = src.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const loc = `${label}:${i + 1}`;
        // 小数 px（10.5px, 11.5px 等）および 10px 未満フォントサイズ禁止
        if (/text-\[(?:[0-9](?:\.[0-9]+)?|\d+\.\d+)px\]/.test(line)) {
          violations.push(`[font-size] ${loc}: ${line.trim()}`);
        }
        // bg-black / bg-white / text-black / text-white（透過含む）禁止
        if (/\b(?:bg|text|border)-(?:black|white)(?:\/\d+)?\b/.test(line)) {
          violations.push(`[fixed-bw] ${loc}: ${line.trim()}`);
        }
        // 固定 hex / rgba(...) 禁止
        if (/(?:text|bg|border)-\[#|rgba?\(/.test(line)) {
          violations.push(`[raw-color] ${loc}: ${line.trim()}`);
        }
        // Tailwind 固定パレット禁止
        if (
          /\b(?:hover:|enabled:|disabled:|focus:)?(?:text|bg|border)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:[0-9]{2,3})\b/.test(
            line,
          )
        ) {
          violations.push(`[palette] ${loc}: ${line.trim()}`);
        }
        // hover:brightness-*（enabled: 付き含む）禁止
        if (/hover:brightness-/.test(line)) {
          violations.push(`[brightness-hover] ${loc}: ${line.trim()}`);
        }
        // disabled:opacity-<100 禁止
        if (/disabled:opacity-(?!100\b)\d+/.test(line)) {
          violations.push(`[disabled-opacity] ${loc}: ${line.trim()}`);
        }
        // var(--...)/<alpha> 禁止
        if (/var\(--[^)]+\)\/\d+/.test(line)) {
          violations.push(`[var-alpha] ${loc}: ${line.trim()}`);
        }
      }
      // Check `disabled:` styled elements reserve base `border`
      const classBlocks = src.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{([^}]*)\})/g);
      for (const m of classBlocks) {
        const val = m[1] ?? m[2] ?? m[3] ?? "";
        if (
          (val.includes("DISABLED_BTN_CLASS") ||
            val.includes("disabled:border-[var(--select-border-disabled)]")) &&
          !/(?<![\w:-])border(?![\w:-])/.test(val)
        ) {
          violations.push(`[unreserved-border] ${label}: ${val.slice(0, 100)}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
